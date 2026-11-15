// =============================================================================
//  FX layer — cinematic rendering features plugged into the engine (round 3).
// =============================================================================
//  Enabled with ?fx=all or a list ?fx=gi,volumetric,ssr,temporal,camera,contact,photomode
//  (default: DEFAULT_FX below). Each feature lives in its own file src/core/fx/<name>.js
//  (+ optional folder src/core/fx/<name>/) and exports:
//
//    export async function create(ctx, api) -> instance | null
//
//  where `api` gives the integration points:
//    api.post                      -> the post object (core/post.js): composer, gtao, bloom, grade...
//    api.insertPass(slot, pass, order=0)
//        slots, in pipeline order:  'hdr'      after the beauty RenderPass, before GTAO   (linear HDR)
//                                   'postAO'   after GTAO, before bloom                    (linear HDR)
//                                   'preGrade' after bloom, before grade                   (linear HDR)
//                                   'ldr'      after tone mapping (OutputPass), before grain (display-referred)
//    api.chainPatch(material, key, fn(shader, renderer))   -> adds an onBeforeCompile patch to a material,
//        chained after existing patches; `key` is appended to customProgramCacheKey (MUST be structural,
//        identical for every material that gets the same code — never per-instance values).
//    api.prepass                   -> { normalTarget } view-space normals (rgb, packed *0.5+0.5) and
//        smoothness in alpha (1 - roughness; material.userData.avgRoughness overrides), current frame.
//    api.depthTexture              -> current-frame scene depth (same as env.uniforms.uSceneDepth).
//
//  Instance (all optional):
//    patchMaterial(material)       called once for every lit mesh material (MeshStandard/Physical/Lambert/Phong)
//                                  after modules build, before shader compilation (interior clones included).
//    async afterBuild()            after all modules + rain occlusion + collision are ready (bake here).
//    beforeFrame(dt, env)          every frame before anything renders (camera jitter etc.).
//    beforePrepass(renderer)       right before the normal/depth prepass.
//    afterPrepass(renderer)        after the prepass, before the beauty pass (depth/normals of THIS frame ready:
//                                  compute screen-space inputs for material patches here, e.g. contact shadows).
//    afterFrame(dt, env)           after the composer rendered.
//    onResize(w, h)                drawing-buffer size changes (pixels).
//    stats()                       -> object merged into window.__report.fx[name]
//
//  Rules for FX authors: only touch your own file(s); never break the default pipeline when your
//  feature is disabled; keep GPU work proportional (half-res where invisible), but ULTRA quality is the
//  goal (RTX 5090). Respect fog (core/fog.js), interior tags, and the env uniforms in ctx.env.uniforms.
import * as THREE from 'three';

export const ALL_FX = ['gi', 'volumetric', 'ssr', 'temporal', 'camera', 'contact', 'photomode'];
export const DEFAULT_FX = ALL_FX;  // integrated 2026-10-12 after the fix round + re-review (verified as fx=all, this order); ?fx=none for the plain pipeline

const FILES = import.meta.glob('./*.js');

export function chainPatch(material, key, fn) {
  material.userData._fxKeys = material.userData._fxKeys || new Set();
  if (material.userData._fxKeys.has(key)) return material;
  material.userData._fxKeys.add(key);
  const prev = material.onBeforeCompile;
  material.onBeforeCompile = function (shader, renderer) {
    if (prev && prev !== THREE.Material.prototype.onBeforeCompile) prev.call(this, shader, renderer);
    fn(shader, renderer);
  };
  const prevKey = material.customProgramCacheKey;
  material.customProgramCacheKey = function () {
    const base = prevKey && prevKey !== THREE.Material.prototype.customProgramCacheKey ? prevKey.call(this) : '';
    return base + '|fx:' + key;
  };
  material.needsUpdate = true;
  return material;
}

export async function loadFX(ctx, post, names) {
  const list = [];
  const slots = post.slots;
  const api = {
    post,
    insertPass(slot, pass, order = 0) { post.insertPass(slot, pass, order); },
    chainPatch,
    get prepass() { return { normalTarget: post.gtao ? post.gtao.normalRenderTarget : null }; },
    get depthTexture() { return post.depthTexture; },
  };
  void slots;
  for (const name of names) {
    const file = FILES[`./${name}.js`];
    if (!file) { console.warn('[fx] no such feature', name); continue; }
    try {
      const mod = await file();
      const inst = await mod.create(ctx, api);
      if (inst) { inst.name = name; list.push(inst); }
    } catch (e) {
      console.error(`[fx ${name}] create failed`, e);
      ctx.report?.errors.push(`fx ${name}: ${e.stack || e}`);
    }
  }
  const run = (fnName, ...a) => { for (const f of list) { if (f[fnName]) { try { f[fnName](...a); } catch (e) { console.error(`[fx ${f.name}] ${fnName}`, e); } } } };
  const patched = new WeakSet();
  return {
    list,
    has: (n) => list.some((f) => f.name === n),
    get: (n) => list.find((f) => f.name === n),
    patchMaterial(m) {
      if (!m || patched.has(m)) return;
      if (!(m.isMeshStandardMaterial || m.isMeshPhysicalMaterial || m.isMeshLambertMaterial || m.isMeshPhongMaterial)) return;
      patched.add(m);
      run('patchMaterial', m);
    },
    async afterBuild() { for (const f of list) if (f.afterBuild) { try { await f.afterBuild(); } catch (e) { console.error(`[fx ${f.name}] afterBuild`, e); ctx.report?.errors.push(`fx ${f.name} afterBuild: ${e.stack || e}`); } } },
    beforeFrame: (dt, env) => run('beforeFrame', dt, env),
    beforePrepass: (r) => run('beforePrepass', r),
    afterPrepass: (r) => run('afterPrepass', r),
    afterFrame: (dt, env) => run('afterFrame', dt, env),
    onResize: (w, h) => run('onResize', w, h),
    stats() { const o = {}; for (const f of list) { try { o[f.name] = f.stats ? f.stats() : true; } catch { o[f.name] = 'err'; } } return o; },
  };
}
