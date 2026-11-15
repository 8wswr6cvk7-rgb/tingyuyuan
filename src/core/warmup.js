// Round 5: non-blocking shader / texture warm-up for a COLD cache (fresh profile, new origin).
//
// Why: the old start() compiled each module root with compileAsync and then "primed" the shadow maps with ONE
// renderer.render(). Every shadow depth / distance, reflection and prepass variant was compiled synchronously
// inside that single task (three waits for each link in onFirstUse), and ANGLE compiled its draw-time D3D
// variants behind it: a 175 s main-thread task on a cold cache => Chrome's "页面无响应" dialog.
//
// How (every step is cut into small tasks, ~40 ms, with a yield in between; the GPU is waited on with fences):
//   1. compile every object's own material (renderer.compile on small batches of objects, all programs in flight
//      at once through KHR_parallel_shader_compile);
//   2. DRY-RUN one full frame (main pass + every shadow pass + nested reflection / capture renders + prepass +
//      composer / FX passes) with renderer.renderBufferDirect intercepted: nothing is drawn, every
//      (material, material state, object kind, scene, render target, renderer state) combination is recorded;
//   3. compile each recorded combination through renderer.compile() on a proxy object (same flags, the recorded
//      material + its per-draw state), again in small batches — this covers what compileAsync never did:
//      shadow / distance materials (also the shared internal ones), override / prepass materials and the
//      fullscreen FX passes;
//   4. poll COMPLETION_STATUS (non-blocking) until every program is linked;
//   5. "touch" every program (uniform / attribute tables: the only sync GL queries) while the GPU is idle;
//   6. upload every material texture with renderer.initTexture in small batches, fence between batches;
//   7. prime the shadow maps with one real render (no compile left in it) and wait on a fence, so ANGLE's
//      draw-time variants compile in the GPU process while the page stays responsive.
// ?warmup=old runs the round-4 path (A/B). Stats land in window.__report.load.warmup.
import * as THREE from 'three';

const now = () => performance.now();
const BUDGET = 40;   // ms of main-thread work per chunk

// yield to the event loop: a MessageChannel task (no 4 ms setTimeout clamp); input and paint run in between
const chan = new MessageChannel(); const waiting = [];
chan.port1.onmessage = () => { const r = waiting.shift(); if (r) r(); };
export const yieldTask = () => new Promise((r) => { waiting.push(r); chan.port2.postMessage(0); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// a program released meanwhile (its material disposed by a bake) must not be queried: GL_INVALID_VALUE
const alive = (p) => !!p && p.program !== undefined && typeof p.isReady === 'function';

/** Wait until the GPU has executed everything issued so far, without blocking the main thread. */
export async function gpuIdle(renderer, maxMs = 300000) {
  const gl = renderer.getContext();
  if (!gl.fenceSync) { await sleep(50); return 0; }
  const t0 = now();
  const s = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0); gl.flush();
  try {
    for (;;) {
      await sleep(16);
      // WebGL2: the sync status is refreshed between tasks (no round trip, never blocks)
      if (gl.getSyncParameter(s, gl.SYNC_STATUS) === gl.SIGNALED || now() - t0 > maxMs) break;
    }
  } finally { gl.deleteSync(s); }
  return now() - t0;
}

/**
 * For module / FX bakes (ctx.precompile): compile everything `root` will draw, for a render into `target`
 * (null = canvas) lit by `scene`'s lights, WITHOUT blocking the main thread; resolves once every new program is
 * linked and its uniform tables are read. Call it right before the first synchronous bake render of new
 * materials (after swapping materials / creating the bake quad), with the bake's render target bound state.
 */
export async function precompile(renderer, root, camera, { target = null, scene = null } = {}) {
  const before = new Set(renderer.info.programs || []);
  const prev = renderer.getRenderTarget();
  renderer.setRenderTarget(target);
  try { renderer.compile(root, camera, scene || (root.isScene ? root : null) || undefined); } finally { renderer.setRenderTarget(prev); }
  const fresh = (renderer.info.programs || []).filter((p) => !before.has(p));
  for (const p of fresh) { while (alive(p) && !p.isReady()) await sleep(16); }
  let t = now();
  for (const p of fresh) { if (!alive(p)) continue; try { p.getUniforms(); p.getAttributes(); } catch (e) { /* link error: three logs it */ } if (now() - t > BUDGET) { await yieldTask(); t = now(); } }
  return fresh.length;
}

// per-draw state that three's shadow pass (getDepthMaterial) and override materials change on a SHARED material
const SNAP = ['side', 'alphaMap', 'alphaTest', 'map', 'clipShadows', 'clippingPlanes', 'clipIntersection', 'displacementMap', 'displacementScale', 'displacementBias', 'wireframe', 'visible'];
const snapKey = (m) => `${m.side}${m.alphaMap ? 'a' + m.alphaMap.channel : ''}${m.alphaTest > 0 ? 't' : ''}${m.map ? 'm' + m.map.channel : ''}${m.clippingPlanes ? 'c' + m.clippingPlanes.length : ''}${m.displacementMap && m.displacementScale !== 0 ? 'd' : ''}${m.wireframe ? 'w' : ''}`;

const geoKeys = new WeakMap();
function geoKey(g) {
  if (!g) return '';
  let k = geoKeys.get(g);
  if (k === undefined) {
    const a = g.attributes;
    k = Object.keys(a).sort().join(',') + (a.color ? ':' + a.color.itemSize : '') + '|' + Object.keys(g.morphAttributes || {}).join(',');
    geoKeys.set(g, k);
  }
  return k;
}
const objKey = (o) => `${o.isInstancedMesh ? 'I' + (o.instanceColor ? 'c' : '') + (o.morphTexture ? 'm' : '') : ''}${o.isBatchedMesh ? 'B' + (o._colorsTexture ? 'c' : '') : ''}${o.isSkinnedMesh ? 'S' : ''}${o.isPoints ? 'P' : o.isLine ? 'L' : o.isSprite ? 'Sp' : ''}|${geoKey(o.geometry)}`;

export function createWarmup(ctx, { post, compileRT, loading }) {
  const { renderer, scene, camera } = ctx;
  const stats = { objects: 0, draws: 0, records: 0, programs0: renderer.info.programs?.length || 0 };
  const emptyTarget = new THREE.Scene();   // fullscreen passes: no lights, no fog, no environment
  const shadowTargets = new WeakMap();      // shadow passes: lights of the scene being rendered, no fog / env
  const shadowTarget = (s) => {
    if (!s || !s.isScene) return s || emptyTarget;
    let t = shadowTargets.get(s);
    if (!t) { t = Object.create(s); t.fog = null; t.environment = null; shadowTargets.set(s, t); }
    return t;
  };
  const ids = new WeakMap(); let nid = 1;
  const idOf = (o) => { if (!o) return 0; let i = ids.get(o); if (!i) { i = nid++; ids.set(o, i); } return i; };
  const label = (s, f) => loading?.set(s, f);
  let small = null;
  const smallRT = () => small || (small = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType }));

  // ------------------------------------------------------------ 1. own materials, in small batches
  async function compileOwn() {
    const list = [];
    scene.traverse((o) => { if ((o.isMesh || o.isPoints || o.isLine || o.isSprite) && o.material) list.push(o); });
    // single-file r1: longest compiles FIRST. ANGLE links the submitted programs on a small worker pool in submission
    // order; the rock program (cold ~55 s alone in fxc) was #115 of 201, started only when ~114 others were done and
    // then ran alone for ~60 s (cold load: every other program ready at 56 s, rock at 116 s). Submitted first it
    // links beside all the others. Measured cold link times (11-13): *_rk rock ~55 s, terrain stones / pavers and
    // the library granite last-to-finish after it. Order only: the same programs are compiled. ?warmorder=0 = old order.
    if (ctx.params?.get?.('warmorder') !== '0') {
      const pri = (o) => { const m = Array.isArray(o.material) ? o.material[0] : o.material, n = (m && m.name) || '';
        return m?.userData?.compileFirst ? 0 : /_rk$/.test(n) ? 0 : /^terrain_(stone|brick)|^stone_granite|^stone_bluestone|^ir_jade|^ir_brocade|^pav_floor_tile|^pav_wood_frame/.test(n) ? 1 : 2; };
      const ord = list.map((o, k) => [pri(o), k, o]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      for (let k = 0; k < ord.length; k++) list[k] = ord[k][2];
    }
    stats.objects = list.length;
    let i = 0;
    const box = { traverse(cb) { const t = now(); for (; i < list.length;) { cb(list[i++]); if (now() - t > BUDGET) break; } }, traverseVisible() {} };
    const prevRT = renderer.getRenderTarget();
    while (i < list.length) {
      renderer.setRenderTarget(compileRT);
      try { renderer.compile(box, camera, scene); } catch (e) { console.warn('[warmup] compile', e); i++; }
      renderer.setRenderTarget(prevRT);
      label('点灯 · 编译着色器 ' + Math.round(100 * i / list.length) + '%', 0.9 + 0.03 * (i / list.length));
      await yieldTask();
    }
  }

  // ------------------------------------------------------------ 2. dry-run capture of one full frame
  function capture() {
    const recs = new Map();
    const stack = [];
    const origRBD = renderer.renderBufferDirect, origRender = renderer.render;
    const culled = [];
    scene.traverse((o) => { if (o.frustumCulled) { culled.push(o); o.frustumCulled = false; } });   // every object, every pass
    const lights = [];
    scene.traverse((o) => { if (o.isLight && o.castShadow && o.shadow) { lights.push([o, o.shadow.needsUpdate]); o.shadow.needsUpdate = true; } });
    const smNU = renderer.shadowMap.needsUpdate; renderer.shadowMap.needsUpdate = true;
    let draws = 0;
    renderer.render = function (s, c) { stack.push([s, c]); try { return origRender.call(this, s, c); } finally { stack.pop(); } };
    renderer.renderBufferDirect = function (cam, s, geometry, material, object) {
      draws++;
      if (!material || !object) return;
      const top = stack[stack.length - 1] || [s, cam];
      const own = material === object.material || (Array.isArray(object.material) && object.material.includes(material));
      // lights come from the render() in progress; fog / environment from the scene passed to this draw
      let target;
      if (s === null || s === undefined) target = shadowTarget(top[0]);           // shadow pass
      else if (s.isScene) target = s;
      else target = top[0] && !top[0].isScene ? top[0] : emptyTarget;             // render(mesh) / fullscreen quad
      const rt = renderer.getRenderTarget();
      const sm = renderer.shadowMap;
      const rkey = `${rt === null ? 'S' : 'T'}${sm.enabled ? 1 : 0}${sm.type}${renderer.toneMapping}${renderer.outputColorSpace}${renderer.localClippingEnabled ? 1 : 0}${renderer.clippingPlanes.length}`;
      const fog = target.isScene ? target.fog : null, env = target.isScene ? target.environment : null;
      const sk = own ? '' : snapKey(material);
      const key = `${material.id}|${sk}|${objKey(object)}|${idOf(target)}|${idOf(fog)}|${idOf(env)}|${rkey}`;
      if (recs.has(key)) return;
      const snap = own ? null : {}; if (snap) for (const k of SNAP) snap[k] = material[k];
      recs.set(key, {
        material, snap, object, target, fog, env, cam: top[1] || cam, rtNull: rt === null,
        rs: { shadow: sm.enabled, type: sm.type, tm: renderer.toneMapping, cs: renderer.outputColorSpace, lc: renderer.localClippingEnabled, cp: renderer.clippingPlanes.slice() },
        group: `${idOf(target)}|${idOf(fog)}|${idOf(env)}|${idOf(top[1] || cam)}|${rkey}`,
      });
    };
    const t0 = now();
    try {
      // up to 3 dry frames: some FX stages only run once a previous frame exists (SSR traces from frame 2 on)
      for (let k = 0; k < 3; k++) {
        const n = recs.size;
        for (const l of lights) l[0].shadow.needsUpdate = true;
        if (post) { post.update(ctx.env, 0); post.render(0); }
        else renderer.render(scene, camera);
        stats.dryFrames = k + 1;
        if (k > 0 && recs.size === n) break;
      }
    } catch (e) { console.warn('[warmup] dry frame', e); stats.dryError = String(e.message || e); }
    finally {
      renderer.renderBufferDirect = origRBD; renderer.render = origRender;   // own properties of the instance
      for (const o of culled) o.frustumCulled = true;
      for (const [l] of lights) l.shadow.needsUpdate = true;   // the real prime render draws them
      renderer.shadowMap.needsUpdate = smNU;
    }
    stats.dryMs = Math.round(now() - t0); stats.draws = draws; stats.records = recs.size;
    resetHistories();
    return [...recs.values()].sort((a, b) => (a.group < b.group ? -1 : a.group > b.group ? 1 : 0));
  }
  // the dry frame ran the FX passes (nothing drawn): drop the histories it marked valid
  function resetHistories() {
    try {
      for (const p of post?.composer.passes || []) if ('histValid' in p) p.histValid = false;
      ctx.fx?.get?.('temporal')?.reset?.();
      const ssr = ctx.fx?.get?.('ssr');
      if (ssr && ssr.enabled === true) { ssr.enabled = false; ssr.enabled = true; }
    } catch (e) { console.warn('[warmup] reset', e); }
  }

  // ------------------------------------------------------------ 3. compile the recorded combinations
  async function compileRecords(recs) {
    let i = 0;
    const prevRT = renderer.getRenderTarget();
    const sm = renderer.shadowMap;
    const keep = { shadow: sm.enabled, type: sm.type, tm: renderer.toneMapping, cs: renderer.outputColorSpace, lc: renderer.localClippingEnabled, cp: renderer.clippingPlanes };
    while (i < recs.length) {
      const g = recs[i];
      const tgt = g.target;
      const keepFog = tgt.isScene ? tgt.fog : undefined, keepEnv = tgt.isScene ? tgt.environment : undefined;
      const box = {
        traverse(cb) {
          const t = now();
          while (i < recs.length && recs[i].group === g.group) {
            const r = recs[i++];
            const m = r.material, back = r.snap ? {} : null;
            if (back) for (const k of SNAP) { back[k] = m[k]; m[k] = r.snap[k]; }
            const p = Object.create(r.object); p.material = m; p.children = [];
            try { cb(p); } catch (e) { stats.recErrors = (stats.recErrors || 0) + 1; if (stats.recErrors < 4) console.warn('[warmup] record', m.name || m.type, e); }
            if (back) for (const k of SNAP) m[k] = back[k];
            if (now() - t > BUDGET) break;
          }
        },
        traverseVisible() {},
      };
      try {
        sm.enabled = g.rs.shadow; sm.type = g.rs.type; renderer.toneMapping = g.rs.tm; renderer.outputColorSpace = g.rs.cs;
        renderer.localClippingEnabled = g.rs.lc; renderer.clippingPlanes = g.rs.cp;
        if (tgt.isScene) { tgt.fog = g.fog; tgt.environment = g.env; }
        renderer.setRenderTarget(g.rtNull ? null : compileRT || smallRT());
        renderer.compile(box, g.cam, tgt);
      } catch (e) { console.warn('[warmup] compile group', e); while (i < recs.length && recs[i].group === g.group) i++; }
      finally {
        if (tgt.isScene && keepFog !== undefined) { tgt.fog = keepFog; tgt.environment = keepEnv; }
        sm.enabled = keep.shadow; sm.type = keep.type; renderer.toneMapping = keep.tm; renderer.outputColorSpace = keep.cs;
        renderer.localClippingEnabled = keep.lc; renderer.clippingPlanes = keep.cp;
        renderer.setRenderTarget(prevRT);
      }
      label('点灯 · 编译着色器 ' + Math.round(100 * i / recs.length) + '%', 0.93 + 0.02 * (i / recs.length));
      await yieldTask();
    }
  }

  // ------------------------------------------------------------ 4. wait for the parallel compiles
  // COMPLETION_STATUS is a round trip to the GPU process: while it is busy one query can take 100+ ms, so poll
  // the pending programs in submission order and stop at the first one still compiling (one query per tick)
  async function waitReady() {
    const progs = (renderer.info.programs || []).slice();
    const t0 = now();
    let k = 0;
    // ?warmlog=1 (debug): time each program becomes ready (polls every pending program per tick)
    const wlog = ctx.params?.has?.('warmlog') ? (stats.progLog = []) : null, seen = new Set();
    for (;;) {
      if (wlog) for (const p of progs) if (!seen.has(p) && alive(p) && p.isReady()) { seen.add(p); wlog.push({ ms: Math.round(now() - t0), name: p.name, key: String(p.cacheKey).slice(0, 80), len: (renderer.getContext().getShaderSource(p.fragmentShader) || '').length }); }
      while (k < progs.length && (!alive(progs[k]) || progs[k].isReady())) k++;
      label('点灯 · 着色器 ' + k + '/' + progs.length, 0.95 + 0.02 * (k / Math.max(1, progs.length)));
      if (k >= progs.length || now() - t0 > 900000) { stats.pendingLeft = progs.length - k; break; }
      await sleep(50);
    }
  }

  // ------------------------------------------------------------ 5. uniform / attribute tables (sync queries, GPU idle)
  async function touch() {
    const progs = (renderer.info.programs || []).slice();
    let t = now();
    for (const p of progs) {
      if (!alive(p)) continue;
      try { p.getUniforms(); p.getAttributes(); } catch (e) { /* failed link: three logs it */ }
      if (now() - t > BUDGET) { await yieldTask(); t = now(); }
    }
  }

  // ------------------------------------------------------------ 6. textures
  async function uploadTextures() {
    const tex = new Set();
    const add = (v) => { if (!v) return; if (v.isTexture) tex.add(v); else if (Array.isArray(v)) for (const x of v) if (x && x.isTexture) tex.add(x); };
    const seen = new Set();
    scene.traverse((o) => {
      const ms = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
      for (const extra of [o.customDepthMaterial, o.customDistanceMaterial]) if (extra) ms.push(extra);
      for (const m of ms) {
        if (seen.has(m)) continue; seen.add(m);
        for (const k in m) { const v = m[k]; if (v && v.isTexture) tex.add(v); }
        if (m.uniforms) for (const k in m.uniforms) add(m.uniforms[k]?.value);
        const u = renderer.properties.get(m).uniforms;   // includes uniforms injected by onBeforeCompile patches
        if (u) for (const k in u) add(u[k]?.value);
      }
    });
    add(scene.environment); add(scene.background);
    const list = [...tex].filter((t) => !t.isRenderTargetTexture && !t.isVideoTexture && !t.isDepthTexture && t.version > 0 &&
      (t.image || t.mipmaps?.length) && renderer.properties.get(t).__version !== t.version);
    stats.textures = list.length;
    let t = now(), n = 0;
    for (const x of list) {
      try { renderer.initTexture(x); } catch (e) { /* bad image: three warns */ }
      n++;
      if (now() - t > BUDGET) {
        label('点灯 · 纹理 ' + n + '/' + list.length, 0.97 + 0.01 * (n / list.length));
        await gpuIdle(renderer, 20000); t = now();
      }
    }
  }

  // ------------------------------------------------------------ 7. shadow priming: one real render, GPU waited on with a fence
  async function prime() {
    const rt = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType });
    const prevRT = renderer.getRenderTarget();
    label('点灯 · 预渲染光影', 0.985);
    await yieldTask();
    const t0 = now();
    renderer.setRenderTarget(rt);
    try { renderer.render(scene, camera); } finally { renderer.setRenderTarget(prevRT); }
    stats.primeCpuMs = Math.round(now() - t0);
    stats.primeGpuMs = Math.round(await gpuIdle(renderer));
    rt.dispose();
    for (const r of ctx.lights.lamps) if (r.light.castShadow) { r.light.shadow.needsUpdate = true; r.refresh = Math.max(r.refresh, 2); }
  }

  return {
    stats,
    async run() {
      const T = now(); let t = T;
      const lap = (k) => { const n = now(); stats[k] = Math.round(n - t); t = n; };
      await compileOwn(); lap('ownMs');
      const recs = capture(); await yieldTask(); lap('captureMs');
      await compileRecords(recs); lap('recordsMs');
      stats.programsSubmitted = renderer.info.programs?.length || 0;
      await waitReady(); lap('readyMs');
      await touch(); lap('touchMs');
      await uploadTextures(); lap('texMs');
      await prime(); lap('primeMs');
      stats.programs = renderer.info.programs?.length || 0;
      stats.totalMs = Math.round(now() - T);
      small?.dispose(); small = null;
      return stats;
    },
  };
}
