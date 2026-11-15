// photomode/materials.js — classification of live materials and their path-tracing stand-ins.
//
// Real-time materials are MeshStandard/Physical + onBeforeCompile patches (library wetness, macro variation,
// per-module tints). The tracer understands plain MeshPhysicalMaterial fields only, so every source material
// becomes one (or a few) MeshPhysicalMaterial(s):
//   std    maps / colour / roughness / clearcoat / sheen / transmission copied; DoubleSide (no light leaks
//          through single-sided shells); vertex colours carry tints, instance colours, wet darkening and an
//          emission mask (alpha). Outdoor (wet-patched) materials get 3 roughness variants: dry / damp / wet,
//          picked PER VERTEX from the rain-occlusion exposure (same map the real-time wetness uses).
//   tri    triplanar library rocks: the library's triplanar maps on box-projected UVs (convert.js).
//   bake   terrain splat + procedural mosaic: top-down capture tiles of the real-time shader (bake.js).
//   water  pond: transmissive physical water, IOR 1.33, turbid jade body.
import * as THREE from 'three';
// r7 s2 (r7_s2_pt_surf W2): capability flags of the traced shader (ptshader.js PM_MOSS_HIT = per-hit moss coverage test)
import * as PTS from './ptshader.js';
import { leafNrmOn, leafNormalMap } from './leafnrm.js';   // r7 s3 parity #10 A (?pmleafnrm)
import { groundPtOn } from './groundpt.js';   // 2026-11-09 GROUND step 2 (parity): D3 sheen-slot inputs + ptshader 42 sentinel
// r7 s3 M3 / M5 (wood look): tile size (m), relief range and resolution of the library wood recipes (derived ORM layer)
import { WOOD as WOOD_RECIPES } from '../../../materials/recipes_wood.js';

const METAL =/bronze|brass|iron|metal|copper|gold|silver|pewter|tin_|steel/i;
const SHELL = /silk|lantern|flame|glow|palace|gongdeng|candleflame/i;   // emitters wrapped around a point light
const PAPER = /paper_window|hj_paper|paper_out|paper_in/i;
// Diffuse translucency (ptshader.js lobe, stored per vertex in the normal layer's w):
//   > 0  'sheet' mode: reflectance x (1 - t), transmittance t (energy split) — the hall's window paper / gauze.
//        Their real-time glow (baked lamp transmission, an emissive term) is dropped: the lamps behind them now
//        shine through physically, by night and by day (diffuse daylight into the rooms).
//   < 0  'leaf' mode: reflectance unchanged + back-lit transmittance |t| x albedo (thin leaf cards). Replaces the
//        real-time foliage shaders' fake back-light glow, which the capture would otherwise turn into emission.
const SHEETS = { paper_window: 0.5 };
// r5: + true leaves (tree_leafTL_true), shrubLeaves, bambooLeavesT (names had no lobe: crowns lost their back-light)
// r6 fix 1 (r6_pt_foliage V4 (B)): 'bambooLea' also matches the moon-gate sprays' 'bambooLeavesT' (no leaf lobe -> black leaves)
const LEAVES = /^(tree_leaf|bambooLea|banana$|shrub|vines$|reeds$|ground$|aquatic$)/;
// r7 P6: bamboo culms + branches (plants/bamboo.js 'bambooCulm': opaque culm map, shares the leaf program's alpha test)
const CULM = /^bambooCulm/;
// r7 P7: alpha-tested moss / ground-cover cards that are not leaf-mode (no translucency lobe) but get the leaves' matte rules
const MATTE_CARDS = /^moss$/;
// 'Glow sheets' (fix round): the hall's OUTSIDE window paper (hall_joinery paper_out: a sheet with a per-vertex
// 'glow' attribute and a live night uniform uHJNight > 0). Its live glow is the module's lamp-transmission bake
// (soft furniture / column silhouettes, sills and corners darker, per-pane condition) — the art direction of the
// lit facade at dusk and night. Traced transmission of the same lamps came out ~0.4 EV dimmer and less warm
// (review finding 12), so the photo jumped in mood. At night the photo now emits the live glow (captured per
// vertex, the paper's own fibre map modulating it) and the lamp-transmission share of the sheet is removed, so
// the lamp light is not counted twice: t_eff = t x (1 - lampsOn). By day (lampsOn = 0) nothing changes: physical
// translucency. ?pmpaperglow=0 restores pure traced transmission. The glow strength (emissiveIntensity of the
// registry's glowMaterials) is set by session.js: 0 during a short metering pass, then 1 / exposure ratio, so the
// screens keep the live view's ratio to the facade after the exposure gain.
const TEX_MEAN = new WeakMap();

/** lamps-on weight of the live paper glow (hall_joinery: smoothstep(env.lamps, 0.05, 0.6)) */
export function lampsOnOf(env) { return THREE.MathUtils.smoothstep(env?.lamps ?? 0, 0.05, 0.6); }
/** live material `src` on `mesh` is a glow sheet: translucent sheet + per-vertex glow + live night glow > 0 */
export function isGlowSheet(renderer, mesh, src) {
  if (!src || !mesh || SHEETS[src.name] === undefined || !mesh.geometry?.attributes?.glow) return false;
  if (!(src.emissive && src.emissive.r + src.emissive.g + src.emissive.b > 0.05)) return false;
  let u = null;
  try { u = renderer.properties.get(src)?.uniforms || null; } catch { u = null; }
  return !!(u?.uHJNight && u.uHJNight.value > 1e-3);
}
/** r6: the hall's INSIDE window paper by day: live room-side daylight glow (hall_joinery uHJDay = PAPER_DAY x day, emissive x
 *  per-vertex glow.y). With the portals gone (envlight.js 'fill'), the traced daylight through porch-shaded paper is far
 *  below the live screens: the photo keeps the live glow like the night glow sheets (metered off, then lit at the live
 *  ratio, session.js _glowIdx). Opt-in ?pmdayglow=1 (see createRegistry: it lifts the film exposure). */
export function isDayGlowSheet(renderer, mesh, src) {
  if (!src || !mesh || SHEETS[src.name] === undefined || !mesh.geometry?.attributes?.glow) return false;
  if (!(src.emissive && src.emissive.r + src.emissive.g + src.emissive.b > 0.05)) return false;
  let u = null;
  try { u = renderer.properties.get(src)?.uniforms || null; } catch { u = null; }
  return !!(u?.uHJDay && u.uHJDay.value > 1e-3);
}

/** mean linear colour of a texture's image (small canvas reduction; DataTexture: strided average) or null */
function textureMean(tex) {
  if (!tex || !tex.image) return null;
  if (TEX_MEAN.has(tex)) return TEX_MEAN.get(tex);
  let out = null;
  try {
    const img = tex.image, srgb = tex.colorSpace === THREE.SRGBColorSpace;
    const lin = (v) => (srgb ? (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4) : v);
    let px = null, n = 0;
    if (img.data && img.width && img.height) {
      const d = img.data, ch = Math.round(d.length / (img.width * img.height)) || 4, scale = d instanceof Uint8Array || d instanceof Uint8ClampedArray ? 1 / 255 : 1;
      px = []; const step = Math.max(1, Math.floor((img.width * img.height) / 4096));
      for (let i = 0; i < img.width * img.height; i += step) { px.push(d[i * ch] * scale, d[i * ch + Math.min(1, ch - 1)] * scale, d[i * ch + Math.min(2, ch - 1)] * scale); n++; }
    } else if (typeof document !== 'undefined' && (img.width || img.videoWidth)) {
      const c = document.createElement('canvas'); c.width = 64; c.height = 64;
      const g = c.getContext('2d', { willReadFrequently: true });
      g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
      g.drawImage(img, 0, 0, 64, 64);
      const d = g.getImageData(0, 0, 64, 64).data;
      px = []; for (let i = 0; i < d.length; i += 4) { px.push(d[i] / 255, d[i + 1] / 255, d[i + 2] / 255); n++; }
    }
    if (px && n) {
      let r = 0, gg = 0, b = 0;
      for (let i = 0; i < px.length; i += 3) { r += lin(px[i]); gg += lin(px[i + 1]); b += lin(px[i + 2]); }
      out = new THREE.Color(r / n, gg / n, b / n);
      if (!(out.r > 1e-3 && out.g > 1e-3 && out.b > 1e-3)) out = null;
    }
  } catch { out = null; }
  TEX_MEAN.set(tex, out);
  return out;
}

// ------------------------------------------------------------------------------------------------ r6 albedo normalisation
// a5-reqs#1 (path-traced 书案: 笔架 / desk grey, near-black): module patches that NORMALISE the albedo map were applied
// twice. The capture (capture.js) swaps every map for white and records diffuseColor as a per-vertex tint that the
// tracer multiplies with the real map again — right for multiplicative patches, wrong when the patch divides by the
// map's own mean or clamps the texel:
//   interior_rooms wear.js   diffuse = uIrAlb x max( mix( 1, T / avg, w ), 0 )          (avg = top mip of the map)
//     white map -> tint = uIrAlb; traced = uIrAlb x T: x avg too dark (ir_hhl / ir_bamboo / ir_jumu 0.19 of live,
//     ir_zitan 0.01, ir_bronze 0.02, ir_inkstone 0.03, measured shots/r6/pt_desk/diag3.json)
//   interior_hall wearPatch  ihT = min( mix( mean, T, k ), uIhMax )
//     white map -> tint = min( mix( mean, 1, k ), uIhMax ) (zitan: the 金星 clamp 0.037) then x T: ih_wood_zitan 0.02
// Per material, the tint gets the factor s = E[ f(T) ] / ( f(white) x E[ T ] ) over the map's texels (GPU
// downsample, 64 x 64 per texture, read back asynchronously before fillBuffers), so the traced mean albedo equals the
// live one while the map keeps its figure. Hints read: material.userData.irU.uIrAlb, userData.ihU.{uIhMap, uIhMax}.
const TEX_SAMPLES = new WeakMap();     // texture -> Float32Array(64 * 64 * 4) linear rgb samples
const SAMPLE_N = 64;
let SQ = null;
function sampler() {
  if (SQ) return SQ;
  const m = new THREE.ShaderMaterial({
    uniforms: { t: { value: null }, uTile: { value: new THREE.Vector2(0, 1) } },
    vertexShader: 'uniform vec2 uTile; varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4( ( uv.x + uTile.x ) / uTile.y * 2.0 - 1.0, uv.y * 2.0 - 1.0, 0.0, 1.0 ); }',
    fragmentShader: 'uniform sampler2D t; varying vec2 vUv; void main(){ gl_FragColor = vec4( texture2D( t, vUv ).rgb, 1.0 ); }',
    depthTest: false, depthWrite: false, blending: THREE.NoBlending, toneMapped: false,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), m); mesh.frustumCulled = false;
  SQ = { m, mesh, cam: new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1) };
  return SQ;
}
/** GPU samples (linear rgb, 64 x 64, auto mip) of every texture in `texs` not sampled yet; one async readback */
async function sampleTextures(renderer, texs) {
  const todo = [...new Set(texs.filter((t) => t && t.isTexture && !t.isDataArrayTexture && !t.isData3DTexture && !t.isCubeTexture && !TEX_SAMPLES.has(t)))];
  for (let b = 0; b < todo.length; b += 64) {
    const batch = todo.slice(b, b + 64), n = batch.length;
    const rt = new THREE.WebGLRenderTarget(SAMPLE_N * n, SAMPLE_N, { type: THREE.FloatType, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false });
    const S = sampler(), prevRT = renderer.getRenderTarget(), prevTM = renderer.toneMapping, prevAuto = renderer.autoClear;
    try {
      renderer.toneMapping = THREE.NoToneMapping; renderer.autoClear = false;
      renderer.setRenderTarget(rt);
      for (let i = 0; i < n; i++) { S.m.uniforms.t.value = batch[i]; S.m.uniforms.uTile.value.set(i, n); renderer.render(S.mesh, S.cam); }
    } finally { S.m.uniforms.t.value = null; renderer.setRenderTarget(prevRT); renderer.toneMapping = prevTM; renderer.autoClear = prevAuto; }
    const W = SAMPLE_N * n, px = new Float32Array(W * SAMPLE_N * 4);
    try {
      if (renderer.readRenderTargetPixelsAsync) await renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, SAMPLE_N, px);
      else renderer.readRenderTargetPixels(rt, 0, 0, W, SAMPLE_N, px);
      for (let i = 0; i < n; i++) {
        const out = new Float32Array(SAMPLE_N * SAMPLE_N * 4);
        for (let y = 0; y < SAMPLE_N; y++) out.set(px.subarray((y * W + i * SAMPLE_N) * 4, (y * W + (i + 1) * SAMPLE_N) * 4), y * SAMPLE_N * 4);
        TEX_SAMPLES.set(batch[i], out);
      }
    } catch (e) { console.warn('[photomode] texture sampling', e); for (const t of batch) TEX_SAMPLES.set(t, null); }
    rt.dispose();
  }
}
// r6 MEAN-MAP CAPTURE. capture.js records every vertex with its maps swapped for WHITE: exact for shaders that only
// MULTIPLY the maps, wrong for shaders that MIX the mapped value toward constants or branch on it:
//   * tree bark (trees/tree_mats.js makeBarkMaterial): moss / lichen / young shoots / wound wood mixed over the map:
//     traced = f(white) x T vs live f(T) -> moss and lichen x the dark bark map: traced 0.51 x live (corridor pose, c1.json);
//   * library WET materials (materials/patch.js, flag W): the rain-film darkening reads the mapped luminance
//     (0.55 + 0.45 clamp(2.5 l): white map -> full darkening) and the damp / film / puddle roughness is min / mix toward
//     constants over roughness x ORM.g: wet paving, tiles, steps traced 0.62-0.79 x live albedo, 0.67-0.78 x live roughness
//     (views diag b1.json: terrain_stone_granite / lane / step, pav_tile, hall_tile).
// For these the capture job renders a PROXY with colour x E[map] and roughness x E[ORM.g] (the maps are still whitened by
// capture.js): captured = f(E[T]); convert.js divides by E[T] / E[G] (plan.meanScale -> registry.setMeanScale ->
// slot().tintScale / roughMean): traced = f(E[T]) / E[T] x T, whose mean is f(E[T]) = the live mean for every f linear in
// the map (and the right operating point of the clamps). Pure multipliers are unchanged (f(E)/E = f(1)). Excluded: the
// albedo-normalising interior patches (their own white-capture correction, normScale; their ROUGHNESS is mean-captured),
// procedural triplanar rocks, alpha-tested / transparent materials (atlas means include empty texels). Albedo: bark + wet
// library materials; roughness: every roughness / ORM map (a pure multiplier comes out identical). Proxies are cached per
// live material (stable capture program keys). ?pmmeancap=0 = off.
const MEAN_CAP = /^tree_bark/;
const MEAN_PROXY = new WeakMap();
// r6 LEAF CAPTURE PROXIES (r6_pt_foliage / client pair 8-9: pink maple). The tree leaf shaders (trees/tree_mats.js, true
// leaves and cards) fade alpha edge-on from the screen derivatives of the view position; a capture POINT has none
// (dFdx = 0 -> normalize(0) -> NaN -> the HLSL saturate makes the fade 0) -> alpha 0 < alphaTest -> every leaf vertex was
// discarded: tree_leafTL_true proxies hit 0 / miss 4.8 M of 35.6 M captured vertices (s1.json capMissTop) and fell back to
// the material colour x atlas (light pink maple). Their capture proxy drops the alpha discard (the capture only records
// tints; the tracer keeps its own alpha test on the atlas), with its own program key. Not the collapsed-leaf discard.
const LEAF_CAP = /^tree_leaf/;
const _defOBC = THREE.Material.prototype.onBeforeCompile, _defKey = THREE.Material.prototype.customProgramCacheKey;
function leafCaptureHooks(live) {
  const obc = live.onBeforeCompile, ck = live.customProgramCacheKey;
  return {
    onBeforeCompile(sh, r) {
      if (obc && obc !== _defOBC) obc.call(this, sh, r);
      sh.fragmentShader = sh.fragmentShader.replace('if ( diffuseColor.a < alphaTest ) discard;', '/* pm capture: no alpha discard (points have no derivatives) */');
    },
    customProgramCacheKey() { return (ck && ck !== _defKey ? ck.call(live) : '') + '|pmleafcap1'; },
  };
}
/** which channels of material m are mean-captured: { alb, rough } (both false = plain white capture) */
function meanCapturable(m) {
  const no = { alb: false, rough: false };
  if (!m || !m.isMeshStandardMaterial || m.alphaTest > 0 || m.transparent || m.alphaMap) return no;
  const ud = m.userData || {};
  if (Array.isArray(ud.photoAlbedo)) return no;
  // roughness: every ORM / roughness map (pure multipliers are unchanged; min / mix / clamp of roughness x G become mean-right)
  const rough = !!m.roughnessMap?.isTexture;
  // albedo: bark and library wet materials (verified, b2.json); not the albedo-normalising interior patches (normScale)
  const alb = !!m.map?.isTexture && !(ud.irU?.uIrAlb || ud.ihU?.uIhMap) && (MEAN_CAP.test(m.name || '') || !!libFlags(m).W);
  return { alb, rough };
}
const texMeanOf = (t) => {
  const px = t ? TEX_SAMPLES.get(t) : null;
  if (!px) return null;
  const n = px.length / 4, E = [0, 0, 0];
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) E[k] += Math.max(0, px[i * 4 + k]);
  return E.map((v) => v / n);
};
/** async, before captureVertices: swap the capture material of mean-capturable jobs for its mean proxy; returns
 *  Map(live material -> { alb: [1 / E[T]] | null, rough: 1 / E[G] | 1, roughK }) */
export async function meanCaptureJobs(ctx, jobs) {
  const out = new Map();
  if (ctx.params?.get?.('pmmeancap') === '0') return out;
  const how = new Map();
  for (const j of jobs) if (!how.has(j.material)) {
    const m = j.material, h = meanCapturable(m);
    if (m && m.alphaTest > 0 && LEAF_CAP.test(m.name || '') && ctx.params?.get?.('pmleafcap') !== '0') h.leaf = true;
    if (h.alb || h.rough || h.leaf) how.set(m, h);
  }
  if (!how.size) return out;
  await sampleTextures(ctx.renderer, [...how].flatMap(([m, h]) => [h.alb ? m.map : null, h.rough ? m.roughnessMap : null]).filter(Boolean));
  const proxy = new Map();
  for (const [m, h] of how) {
    const E = h.alb ? texMeanOf(m.map) : null, G = h.rough ? texMeanOf(m.roughnessMap) : null;
    const e = E && Math.min(E[0], E[1], E[2]) > 1e-3 ? E : null, g = G && G[1] > 0.02 ? G[1] : null;
    if (!e && !g && !h.leaf) continue;
    let p = MEAN_PROXY.get(m);
    if (!p) { p = new m.constructor(); MEAN_PROXY.set(m, p); }
    const ud = m.userData; m.userData = {};
    try { p.copy(m); } finally { m.userData = ud; }
    p.userData = ud;
    if (h.leaf) { const k = leafCaptureHooks(m); p.onBeforeCompile = k.onBeforeCompile; p.customProgramCacheKey = k.customProgramCacheKey; }
    else { p.onBeforeCompile = m.onBeforeCompile; p.customProgramCacheKey = m.customProgramCacheKey; }
    if (e) p.color.setRGB(m.color.r * e[0], m.color.g * e[1], m.color.b * e[2]);
    if (g) p.roughness = (m.roughness ?? 1) * g;
    proxy.set(m, p);
    if (!e && !g) continue;                                      // leaf proxy only: no mean scales
    // roughK: a proxy factor still > 1 reaches the capture clamped (see convert.js / roughK below)
    // r7 s2 fix1 W10: bark plate brightness rHi = mean luminance of the map's upper half / its mean (see convert.js barkHi)
    let rHi = null;
    if (e && MEAN_CAP.test(m.name || '')) {
      const px = TEX_SAMPLES.get(m.map);
      if (px) {
        const n = px.length / 4, L = new Float32Array(n); let s0 = 0;
        for (let i = 0; i < n; i++) { L[i] = 0.2126 * px[i * 4] + 0.7152 * px[i * 4 + 1] + 0.0722 * px[i * 4 + 2]; s0 += L[i]; }
        const med = Float32Array.from(L).sort()[n >> 1]; let s1 = 0, c1 = 0;
        for (let i = 0; i < n; i++) if (L[i] >= med) { s1 += L[i]; c1++; }
        if (s0 > 0 && c1 > 0) rHi = Math.max(1, Math.min(3, (s1 / c1) / (s0 / n)));
      }
    }
    out.set(m, { alb: e ? [1 / e[0], 1 / e[1], 1 / e[2]] : null, rough: g ? 1 / g : 1, roughK: g && p.roughness > 1 ? Math.min(p.roughness, 3) : 1, rHi });
  }
  for (const j of jobs) { const p = proxy.get(j.material); if (p) j.material = p; }
  return out;
}
/** tint factor (rgb) for an albedo-normalising material (see above) from its map's samples, or null */
function normalisationScale(src) {
  const ud = src.userData || {};
  const ir = ud.irU?.uIrAlb?.value, ih = ud.ihU?.uIhMap?.value ? ud.ihU : null;
  if (!src.map || (!(ir && ir.w !== 0) && !ih)) return null;
  const px = TEX_SAMPLES.get(src.map);
  if (!px) return null;
  const n = px.length / 4, E = [0, 0, 0], F = [0, 0, 0], fw = [1, 1, 1];
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) E[k] += Math.max(0, px[i * 4 + k]);
  for (let k = 0; k < 3; k++) E[k] = Math.max(1e-4, E[k] / n);
  if (ir && ir.w !== 0) {
    if (ir.w < 0) return null;                                  // live debug views (?irdbgavg)
    const w = ir.w;                                             // avg (top mip) ~ the texel mean
    for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) F[k] += Math.max(0, 1 + (px[i * 4 + k] / E[k] - 1) * w);
  } else {
    const M = ih.uIhMap.value, X = ih.uIhMax?.value || { x: 64, y: 64, z: 64 };
    const mean = [M.x, M.y, M.z], kk = M.w, mx = [X.x, X.y, X.z];
    for (let k = 0; k < 3; k++) fw[k] = Math.max(1e-4, Math.min(mean[k] + (1 - mean[k]) * kk, mx[k]));
    for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) F[k] += Math.min(mean[k] + (px[i * 4 + k] - mean[k]) * kk, mx[k]);
  }
  const s = [0, 1, 2].map((k) => Math.max(0, F[k] / n) / (fw[k] * E[k]));
  return s.every((v) => Number.isFinite(v)) && s.some((v) => Math.abs(v - 1) > 0.02) ? s : null;
}

/** library flags from customProgramCacheKey: 'ml2:WPMAKHOS' -> { W:1, P:1, ... } */
function libFlags(m) {
  let key = '';
  try { key = m.customProgramCacheKey ? String(m.customProgramCacheKey()) : ''; } catch { key = ''; }
  const mm = key.match(/ml2?:([A-Z]+)/);
  const f = {};
  if (mm) for (const ch of mm[1]) f[ch] = 1;
  f._key = key;
  return f;
}

let RIPPLES = null;
/** tileable 512² normal map of drizzle rain rings (damped radial waves around random impacts, wrapped). */
function rippleNormalMap() {
  if (RIPPLES) return RIPPLES;
  const N = 512, H = new Float32Array(N * N);
  let seed = 12345;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  for (let k = 0; k < 70; k++) {
    const cx = rnd() * N, cy = rnd() * N;
    const age = rnd();                                   // ring radius grows, amplitude decays with age
    const R = 4 + 40 * age, A = (1 - age) * (1 - age) * (0.5 + 0.5 * rnd()), lam = 5 + 2 * rnd();
    const ext = Math.ceil(R + 3 * lam);
    for (let dy = -ext; dy <= ext; dy++) for (let dx = -ext; dx <= ext; dx++) {
      const r = Math.hypot(dx, dy), x = r - R;
      if (Math.abs(x) > 3 * lam) continue;
      const v = A * Math.cos(2 * Math.PI * x / lam) * Math.exp(-(x * x) / (2 * lam * lam)) * (R / (R + r * 0.25));
      const px = ((Math.round(cx + dx) % N) + N) % N, py = ((Math.round(cy + dy) % N) + N) % N;
      H[py * N + px] += v;
    }
  }
  const data = new Uint8Array(N * N * 4), s = 0.9;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const hx = H[y * N + ((x + 1) % N)] - H[y * N + ((x + N - 1) % N)];
    const hy = H[((y + 1) % N) * N + x] - H[((y + N - 1) % N) * N + x];
    let nx = -hx * s, ny = -hy * s, nz = 1; const l = Math.hypot(nx, ny, nz); nx /= l; ny /= l; nz /= l;
    const i = (y * N + x) * 4;
    data[i] = Math.round((nx * 0.5 + 0.5) * 255); data[i + 1] = Math.round((ny * 0.5 + 0.5) * 255); data[i + 2] = Math.round((nz * 0.5 + 0.5) * 255); data[i + 3] = 255;
  }
  const t = new THREE.DataTexture(data, N, N, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.minFilter = THREE.LinearFilter; t.magFilter = THREE.LinearFilter; t.generateMipmaps = false;
  t.colorSpace = THREE.NoColorSpace; t.name = 'pm_ripples'; t.needsUpdate = true;
  RIPPLES = t;
  return t;
}

// ------------------------------------------------------------------------------------------------ r7 s2 moss carpet (W2)
// The live moss (plants/ground.js mossMaterial) tints each fragment by its shoot height H (map alpha):
//   rgb *= mix( LO, HI, clamp( lev x 1.4 + H x 0.35 ) ),  lev = shell level (mossA.y)
// The capture renders the map WHITE (H = 1): every traced moss vertex carried the tint of the TALLEST shoots (~6-9 % brighter
// and yellower than the live mean). MOSS_EH[map] = E[ H | H >= T ] over the atlas (the texels a fragment with threshold T
// shows), 0 <= T <= 2 in steps of 1/64: convert.js rescales the captured tint per vertex by f(lev, E[H|H>=T]) / f(lev, 1).
export const MOSS_LO = [0.82, 0.86, 0.8], MOSS_HI = [1.12, 1.1, 0.92], MOSS_EH_N = 129;
const MOSS_EH = new WeakMap(), MOSS_FILL = new Map();
export function mossHeightTable(map) {
  if (!map?.image?.data || !map.image.width) return null;
  if (MOSS_EH.has(map)) return MOSS_EH.get(map);
  const d = map.image.data, n = map.image.width * map.image.height, ch = Math.round(d.length / n) || 4;
  const hist = new Float64Array(256);
  for (let i = 0; i < n; i++) hist[d[i * ch + Math.min(3, ch - 1)]]++;
  const out = new Float32Array(MOSS_EH_N);
  for (let k = 0; k < MOSS_EH_N; k++) {
    const T = k / 64; let s = 0, c = 0;
    for (let a = Math.min(256, Math.ceil(T * 255 - 1e-6)); a < 256; a++) { s += hist[a] * a / 255; c += hist[a]; }
    out[k] = c > 0 ? s / c : Math.min(1, T);
  }
  MOSS_EH.set(map, out);
  return out;
}
// r7 s2 fix2 W2 (verifier: far lawn milky +16 L over RT at g_nwBay / g_hillSW, pondClient patches darker than RT): the live
// carpet samples H MIP-FILTERED (LinearMipmapLinear, anisotropy 8, 512 texels per 0.6 m) and blends 3 rotated lookups, so at
// distance H tends to its local mean (~.25) and coverage(T) becomes a STEP there: the base shell (T < ~.25) is fully covered,
// the upper shells (lev .42 / .68) vanish. The tracer tests mip-0 texels: 18-32 % soil holes in the lawn (pale soil, milky)
// and the bright upper-shell tips. MOSS_MIP[map] = per mip level m (0..6) the threshold T' whose per-TEXEL coverage equals
// the mip-m coverage at T (quantile match, T = k / 64): convert.js picks m from the shot camera's pixel footprint per vertex.
export const MOSS_MIP_L = 7;
const MOSS_MIP = new WeakMap();
export function mossMipTable(map) {
  if (!map?.image?.data || !map.image.width) return null;
  if (MOSS_MIP.has(map)) return MOSS_MIP.get(map);
  const d = map.image.data, W0 = map.image.width, H0 = map.image.height, n0 = W0 * H0, ch = Math.round(d.length / n0) || 4;
  let A = new Float32Array(n0), w = W0, h = H0;
  for (let i = 0; i < n0; i++) A[i] = d[i * ch + Math.min(3, ch - 1)] / 255;
  const B = 1024;
  const cumOf = (arr) => { const hist = new Float64Array(B + 2); for (let i = 0; i < arr.length; i++) hist[Math.min(B, Math.round(arr[i] * B))]++; for (let i = B; i >= 0; i--) hist[i] += hist[i + 1]; for (let i = 0; i <= B + 1; i++) hist[i] /= arr.length; return hist; };   // cum[j] = P(H >= j / B)
  const cum0 = cumOf(A);
  const Q = new Float32Array(MOSS_MIP_L * MOSS_EH_N);
  for (let m = 0; m < MOSS_MIP_L; m++) {
    if (m > 0 && w >= 2 && h >= 2) {   // GPU-like 2 x 2 box mip
      const w2 = w >> 1, h2 = h >> 1, N = new Float32Array(w2 * h2);
      for (let y = 0; y < h2; y++) for (let x = 0; x < w2; x++) N[y * w2 + x] = (A[2 * y * w + 2 * x] + A[2 * y * w + 2 * x + 1] + A[(2 * y + 1) * w + 2 * x] + A[(2 * y + 1) * w + 2 * x + 1]) * 0.25;
      A = N; w = w2; h = h2;
    }
    const cm = m === 0 ? cum0 : cumOf(A);
    for (let k = 0; k < MOSS_EH_N; k++) {
      const j0 = Math.ceil((k / 64) * B - 1e-6), c = j0 > B ? 0 : cm[j0];
      let Tq;
      if (m === 0) Tq = k / 64;
      else if (c >= 1 - 1e-6) Tq = 0;
      else if (c <= 1e-6) Tq = 1.01;
      else { let j = 0; while (j <= B && cum0[j] >= c) j++; const a = j - 1; Tq = (a >= 0 && Math.abs(cum0[a] - c) <= Math.abs(cum0[j] - c)) ? a / B : j / B; }
      Q[m * MOSS_EH_N + k] = Tq;
    }
  }
  const out = { Q, L: MOSS_MIP_L, W: W0 };
  MOSS_MIP.set(map, out);
  return out;
}
// 'Gap' texels of the moss atlas (plants/ground.js makeMossTex: the dark background between the shoots, H 0.04, linear
// (0.035, 0.045, 0.016), and soil specks, H 0.02): the base shell shows them at mip 0 in the tracer as near-black flecks, where
// the live view blends them with 3 rotated lookups and mip filtering. ?pmmossfill=<k> (default 0.3 since fix1, fix0 0.6, 0 = off) pulls their colour
// k of the way toward the local mean of the covered texels (H >= 0.08, 13 x 13 texel box, linear light); alpha (H) untouched.
// A derived texture of the SAME size replaces the moss map (no extra texture layer).
export function mossFilledMap(map, k, kb = 0) {
  if (!(k > 0 || kb > 0) || !map?.image?.data || !map.image.width) return null;
  const key = map.uuid + ':' + k + ':' + kb;
  if (MOSS_FILL.has(key)) return MOSS_FILL.get(key);
  let t = null;
  try {
    const W = map.image.width, H = map.image.height, src = map.image.data, n = W * H, ch = Math.round(src.length / n) || 4;
    if (ch !== 4 || !(src instanceof Uint8Array || src instanceof Uint8ClampedArray)) { MOSS_FILL.set(key, null); return null; }
    const toL = new Float32Array(256); for (let i = 0; i < 256; i++) { const v = i / 255; toL[i] = v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }
    const toS = (v) => Math.max(0, Math.min(255, Math.round(255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055))));
    const A = new Float32Array(n * 4);                       // masked linear rgb + mask
    for (let i = 0; i < n; i++) { if (src[i * 4 + 3] >= 20) { A[i * 4] = toL[src[i * 4]]; A[i * 4 + 1] = toL[src[i * 4 + 1]]; A[i * 4 + 2] = toL[src[i * 4 + 2]]; A[i * 4 + 3] = 1; } }
    const R = 6, B = new Float32Array(n * 4);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {          // horizontal box (wrap)
      let a0 = 0, a1 = 0, a2 = 0, a3 = 0;
      for (let o = -R; o <= R; o++) { const j = (y * W + ((x + o) % W + W) % W) * 4; a0 += A[j]; a1 += A[j + 1]; a2 += A[j + 2]; a3 += A[j + 3]; }
      const i = (y * W + x) * 4; B[i] = a0; B[i + 1] = a1; B[i + 2] = a2; B[i + 3] = a3;
    }
    const out = new Uint8Array(src);
    let filled = 0;
    // r7 s2: ?pmmossblur=<kb> (default 0 since fix1 - it smeared the near carpet; fix0 0.5): H -> mix(H, 3 x 3 mean, kb) - the live moss blends 3 rotated lookups of the tile and
    // mip-filters it, so a fragment rarely sees an isolated gap texel: per-hit coverage at low thresholds (T .05-.15, the frayed
    // carpet edges) 0.82 single texel vs 0.86-0.91 live-like (offline, real atlas); high T unchanged (T .4: .119 vs .112)
    if (kb > 0) for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      let a = 0; for (let oy = -1; oy <= 1; oy++) for (let ox = -1; ox <= 1; ox++) a += src[((((y + oy) % H) + H) % H * W + (((x + ox) % W) + W) % W) * 4 + 3];
      const i = (y * W + x) * 4; out[i + 3] = Math.max(0, Math.min(255, Math.round(src[i + 3] + (a / 9 - src[i + 3]) * kb)));
    }
    if (k > 0) for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = y * W + x; if (src[i * 4 + 3] >= 20) continue;
      let a0 = 0, a1 = 0, a2 = 0, a3 = 0;
      for (let o = -R; o <= R; o++) { const j = ((((y + o) % H) + H) % H * W + x) * 4; a0 += B[j]; a1 += B[j + 1]; a2 += B[j + 2]; a3 += B[j + 3]; }
      if (a3 < 1) continue;
      for (let c = 0; c < 3; c++) { const m = (c === 0 ? a0 : c === 1 ? a1 : a2) / a3, v = toL[src[i * 4 + c]]; out[i * 4 + c] = toS(v + (m - v) * k); }
      filled++;
    }
    t = new THREE.DataTexture(out, W, H, THREE.RGBAFormat);
    t.colorSpace = map.colorSpace; t.wrapS = map.wrapS; t.wrapT = map.wrapT; t.flipY = map.flipY; t.channel = map.channel ?? 0;
    t.offset.copy(map.offset); t.repeat.copy(map.repeat); t.center.copy(map.center); t.rotation = map.rotation;
    t.matrixAutoUpdate = map.matrixAutoUpdate; t.matrix.copy(map.matrix);
    t.magFilter = map.magFilter; t.minFilter = map.minFilter; t.generateMipmaps = map.generateMipmaps; t.anisotropy = map.anisotropy;
    t.name = (map.name || 'moss') + ':pmFill'; t.userData.pmFilled = filled; t.needsUpdate = true;
  } catch (e) { console.warn('[photomode] moss fill', e); t = null; }
  MOSS_FILL.set(key, t);
  return t;
}

export function createRegistry(ctx, bake, opt = {}) {
  const { renderer } = ctx;
  const tp = (ctx.params.get('pmtrans') || '').split(',').map(parseFloat);
  const leafT = Number.isFinite(tp[0]) ? tp[0] : 0.35, sheetK = Number.isFinite(tp[1]) ? tp[1] : 1;
  // r7 P6 / P7 (r7_s1_pt_surf): ?pmculm=0 = the round-6 culm conversion (flat facets, coat 0.26 @ 0.3, specular 0.6, no floor);
  // ?pmleafrmin=<r> = per-vertex roughness floor of alpha-tested leaf-mode plant / tree leaves (default 0.5; 0 = off)
  const culmFix = ctx.params.get('pmculm') !== '0';
  // r7 P5b (client: "pt的荷叶有这种三角面的棱角而rt没有"): base() shades EVERY alpha-tested DoubleSide card with the flat face
  // normal (meant for crown / 'volume' normal cards). Plant materials whose vertex normals ARE the sheet normals (plBent 0:
  // lotus leaves + petals, lily pads, banana, near-path true-leaf bamboo, true-leaf shrubs) get a SMOOTH twin material;
  // convert.js uses it per mesh with per-vertex normals clamped to <= pmsmoothleaf degrees (default 35) from the mesh's own
  // area-weighted surface normal (leafStrip 'bent' crown blends can never point below the hit face). ?pmsmoothleaf=0 = r6 flat.
  const slp = ctx.params.get('pmsmoothleaf'), slDeg = parseFloat(slp ?? '');
  const bentSmooth = ctx.params.get('pmbentsm') !== '0';   // r7 s3 CLIENT DECISION 2026-11-03: default ON (?pmbentsm=0 = stage 2)
  const smoothLeaf = slp !== '0', smoothCos = Math.cos((Number.isFinite(slDeg) && slDeg > 1 ? Math.min(80, slDeg) : 35) * Math.PI / 180);
  // r7 P5: alpha-tested leaf maps get the outline fix in the tracer's texture arrays (textures.js RimCopyMaterial); ?pmrim=0 = off
  const rimFix = ctx.params.get('pmrim') !== '0';
  const lrm = parseFloat(ctx.params.get('pmleafrmin') ?? ''), leafRMin = Number.isFinite(lrm) ? Math.max(0, Math.min(0.9, lrm)) : 0.5;
  // r7 fix1 (r7_s1_pt_surf, verifier G1 / P7): ?pmbarkao=0 = no texture AO on the traced bark (BARK AO in base());
  // ?pmmossmatte=0 = the moss keeps its live specular / clear coat; ?pmleafspecmax=<f> = cap of the plant leaf specular
  // (scales F0 AND F90) before the sky occlusion, default 0.2 (fix1: 0.3), 0 = off
  const barkAO = ctx.params.get('pmbarkao') !== '0';
  const mossMatte = ctx.params.get('pmmossmatte') !== '0';
  // r7 fix1b (P5 lotus / lily, P7 grazing leaf tops): ?pmleafcoat=0 = plant leaves / lily pads keep the halved live rain coat
  const leafMatte = ctx.params.get('pmleafcoat') !== '0';
  const lsm = parseFloat(ctx.params.get('pmleafspecmax') ?? ''), leafSpecMax = Number.isFinite(lsm) ? Math.max(0, Math.min(1, lsm)) : 0.2;   // fix1b: 0.3 -> 0.2 (corMaple lotus pale 2.84 -> 2.51 %)
  // r7 s2 W3a (r7_s2_pt_surf; plant shade read black): the plants bake their AO into the VERTEX COLOUR (k x ao x tint; bamboo
  // ao .5-1, shrubs .3-1, grass .55-1); the capture keeps it in the traced tint AND the tracer occludes physically: counted
  // twice. ?pmplao=<k> (default 0.7, 0 = off): tint / clamp(mean vertex colour, .25, 1)^k on PLANT materials (plants module
  // plUniforms), not the moss carpet (W2 owns its colour). W3b: ?pmplkp=<cap> (default 3.6, 0 = stage 1): the live sheet-SSS /
  // traced strength ratio kPar = w x L / |t| for every plant leaf family (stage 1: tree leaves / bamboo only; ground, shrubs,
  // vines, reeds, banana, lotus kept |t| 0.35 vs live 0.76-1.24), capped; never the moss (not leaf mode).
  const pao = parseFloat(ctx.params.get('pmplao') ?? ''), plAOk = Number.isFinite(pao) ? Math.max(0, Math.min(1.5, pao)) : 0.7;
  const pkp = parseFloat(ctx.params.get('pmplkp') ?? ''), plKpCap = Number.isFinite(pkp) ? Math.max(0, Math.min(6, pkp)) : 3.6;
  const isPlantMat = (src) => !!src?.userData?.plUniforms && !((src.userData.plUniforms.plMoss?.value ?? 0) > 0.5) && !MATTE_CARDS.test(src.name || '');
  // r7 s2 fix1 (verifier G1 / W6 / W3): W3a / W3b reached the pond plants (client_cam0_14 lotus lime + green reflection, overview
  // blossoms with bloom haloes), the westCourt bamboo crowns (lime, p50 80.8 -> 84.5) and the banana (transmission glow over RT).
  // Restricted to the understorey / bamboo shade they were meant for: pond plants (lotus leaves + blossoms, pads, reeds) keep the
  // stage-1 AO and kPar (?pmplpond=1 = the fix-0 state); bamboo leaves divide out only the vertex AO BELOW a knee (deep inner
  // leaves lift, the sky-facing crown periphery keeps its stage-1 tone; ?pmplbamk=<knee>, default 0.6, 1 = fix-0); the banana
  // kPar is capped (?pmplkpban=<cap>, default 2.0; 3.6 = fix-0).
  const POND_PL = /^(aquatic|reeds|floatingPads|lotus|beads|waterBead)/;
  const plPond = ctx.params.get('pmplpond') === '1';
  const isShadePl = (src) => isPlantMat(src) && (plPond || !POND_PL.test(src.name || ''));
  const pbk = parseFloat(ctx.params.get('pmplbamk') ?? ''), plBamKnee = Number.isFinite(pbk) ? Math.max(0.25, Math.min(1, pbk)) : 0.6;   // f2: .8 -> westCourt crowns p50 82.5 sat .340; .6 -> 79.8 / .318
  const pkb = parseFloat(ctx.params.get('pmplkpban') ?? ''), plKpBan = Number.isFinite(pkb) ? Math.max(1, Math.min(6, pkb)) : 2.0;
  // ?pmplpondao=<k> (default 0): the W3a AO divide alone (no kPar) for the pond plants (pondClient lotus p50 >= 58 line)
  const ppa = parseFloat(ctx.params.get('pmplpondao') ?? ''), plPondAO = Number.isFinite(ppa) ? Math.max(0, Math.min(1.5, ppa)) : 0;
  const plAOOf = (src) => (plAOk > 0 && isShadePl(src) ? plAOk : plPondAO > 0 && isPlantMat(src) && POND_PL.test(src.name || '') ? plPondAO : 0);
  // (knee on the near true-leaf bamboo 'bambooLeaves*' only; 'bambooLeaf' = 箬竹 ruo + far groves keeps the full W3a lift: moongate)
  const plAOKneeOf = (src) => (/^bambooLeaves/.test(src?.name || '') ? plBamKnee : 1);
  // r7 s2 W6 (willow / mid crowns lime): the live tree leaves darken by the crown AO (trees/tree_mats.js: indirect x ao, direct
  // x mix(1, ao, uDirAO), ao >= .34 for true leaves) - lighting the capture never sees; the traced crown exteriors take the full
  // sky. ?pmcrownao=<k> (default 0.25, 0 = off): tree_leaf albedo x mix(1, max(crownAO, .34), k), crownAO per vertex = the
  // proxy's tlC.w / the cards' leafAO attribute (convert.js).
  const cak = parseFloat(ctx.params.get('pmcrownao') ?? ''), crownAOk = Number.isFinite(cak) ? Math.max(0, Math.min(1, cak)) : 0.25;
  const crownAOOf = (src) => (crownAOk > 0 && /^tree_leaf/.test(src?.name || '') ? crownAOk : 0);
  const wtq = parseFloat(ctx.params.get('pmwillowt') ?? ''), willowK = crownAOk > 0 ? (Number.isFinite(wtq) ? Math.max(0.1, Math.min(1.5, wtq)) : 0.6) : 1;
  // r7 s2 W8 (hill rock tops = wet plastic with pale streaks; highlight share 8.3 % vs RT 1.2 %): procedural triplanar rocks
  // (photoAlbedo) are captured per vertex - roughness >= .45 film, but no live specular occlusion (rkI / rkMAO^2, grain masking)
  // and the library normal map at full strength on box-projected UVs streaks the sky reflection. ?pmrockmatte=spec,rmin,nrm
  // (default 0.4,0.65,0.6 = a1 'strong': hill top box highlight share 8.4 -> 2.2 %, mean 84.4 -> 79.9, RT 76.9; a1 'new' .55,.6,.7:
  // 3.3 % / 81.7; 0 = off): specularIntensity x spec, per-vertex roughness floor rmin, normalScale x nrm.
  const rmq = ctx.params.get('pmrockmatte'), rmv = (rmq || '').split(',').map(parseFloat);
  // r7 s2 fix1 (verifier W8: rocks flatter, pits / lichen relief faded; rock2 = a VERTICAL face still 16.5 % highlights): normal
  // scale back to x1 (nrm default 1.0) and a 4th value rminV: per-vertex roughness floor on steep faces (|n.y| .7 -> .3 blends
  // rmin -> rminV; default 0 = OFF: in-page A/B (f2) rock2 highlight share 16.0 -> 11.8 %, but the full-spp r7cap check (fx1)
  // gave rock2 17.8 (fix0 16.5) and the pondClient plinth ring 79.4 (fix0 75.0) -> no measured gain). ?pmrockmatte=.4,.65,.6 = fix-0.
  // r7 s2 CLEANUP S2 (verifier: the matte floor flattens far rock relief - pondClient far bank |Lap| 24.2 -> 22.6, ground bisect
  // ?pmrockmatte=0 +12 %; far rocks show no glint): ?pmrockfade=<d0>,<d1> (m from the shot camera; default 0 = off = fix2): the
  // per-vertex roughness floor fades out over d0 -> d1, and vertices beyond (d0 + d1) / 2 use a far copy with the live specular /
  // normal strength (no spec x .4).
  const rfq = (ctx.params.get('pmrockfade') || '').split(',').map(parseFloat);
  // A2 (@128): fade 12,20 -> pondClient far bank |Lap| 23.6 -> 25.2 (BEFORE 24.2), glint .37 -> .42 (RT .60), no sheen -> DEFAULT 12,20 (0 = fix2).
  // ?pmrocknear=<k>,<d> (default 2,8; 0 = off; needs the fade): rock vertices within d m of the shot camera use a third copy with the
  // normal map x k: the g_hillSW rocks (5.7-6.3 m) lost their relief under the matte floor (|Lap| BEFORE 29.4 = glossy streaks, hl 39.8 %;
  // fix2 20.6; A2 nrm 1.4 / 1.7: 22.2 / 23.7, matte) while a global nrm raises the hill rock-top highlight share (9-12 m: 3.95 -> 4.9).
  // r7 s2 REVERT PASS (verify4 W9: pondClient far bank |Lap| 23.1 < BEFORE 24.2 at 512): default 12,20 -> 12,14 = procedural rocks beyond
  // 13 m use the live (stage-1) specular / normal again; the hill rocks (9-12 m) and g_hillSW rocks keep the matte. ?pmrockfade=12,20 = cleanup.
  if (!rfq.length || !Number.isFinite(rfq[0])) { rfq[0] = 12; rfq[1] = 14; }
  const rockFade = Number.isFinite(rfq[0]) && rfq[0] > 0 ? [rfq[0], Number.isFinite(rfq[1]) && rfq[1] > rfq[0] ? rfq[1] : rfq[0] * 1.6] : null;
  const rnq = (ctx.params.get('pmrocknear') ?? '').split(',').map(parseFloat);
  const rockNear = !rockFade || ctx.params.get('pmrocknear') === '0' ? null : { k: Number.isFinite(rnq[0]) ? Math.max(0.5, Math.min(4, rnq[0])) : 1.57, d: Number.isFinite(rnq[1]) ? Math.max(0, Math.min(30, rnq[1])) : 8 };
  // CLEANUP S2 (A2 / A3 @128): the rock relief at 8-16 m (ground's G2 boxes: hill bank1 / bank2, pondClient bank / far bank) needs the
  // normal map above x1 under the matte floor: A2 nrm 1.4 (rk1) bank1 17.8 -> 20.5 (BEFORE 18.4), pond bank 19.6 -> 21.4 (21.4), far bank
  // 23.6 -> 25.2 (24.2); A3 hill rocks at x2 (rn12): bank1 18.6 -> 23.7, bank2 15.5 -> 22.3 (17.3) but rock-top highlight share 3.35 -> 4.01
  // (line 3) -> nrm default 1.0 -> 1.4 (fix2 = ?pmrockmatte=.4,.65,1), near copy (?pmrocknear) x1.57 = 2.2 within 8 m (g_hillSW rocks:
  // A3 x2 |Lap| 24.5, x2.5 26.5 (line 25) with box-projected 'wood-grain' streaks by eye -> 2.2)
  const rockMatte = rmq === '0' ? null : { spec: Number.isFinite(rmv[0]) ? rmv[0] : 0.4, rmin: Number.isFinite(rmv[1]) ? rmv[1] : 0.65, nrm: Number.isFinite(rmv[2]) ? rmv[2] : 1.4, rminV: Number.isFinite(rmv[3]) ? rmv[3] : 0 };
  // r7 s2 W10 (d07 / maple trunks = smooth sage SATIN plates, p90 89.5 vs RT 74.4): the bark's specular stays at the plate
  // faces' full sky reflection in the tracer (live: crown / SSAO-occluded IBL specular; moss patches at roughness .97 the
  // per-vertex capture misses). ?pmbarkmatte=spec,rmin (e.g. 0.6,0.6): tree_bark specularIntensity x spec, per-vertex
  // roughness floor rmin. Default OFF until the A/B (refine.js camera-local refinement brings the moss / lichen patches).
  const bmq = ctx.params.get('pmbarkmatte'), bmv = (bmq || '').split(',').map(parseFloat);
  // r7 s2 fix1 W5b (verifier: g_hillSW treads glossy white streak glints 4.3 % vs RT 0.8 %, g_pebbleCourt wet slab a pale silver
  // sheet with white slab-edge lines, 89 vs RT 65): the per-vertex captured rain-film roughness (granite .25 / bluestone .16 tops)
  // interpolated over the fan-triangulated paving / step tops mirrors the bright overcast sky in radial streaks; the live view
  // shows a matte damp stone there. ?pmpaverough=<r> = per-vertex roughness floor of the terrain stone / paving / step materials
  // (opt-in until its A/B; 0 = off).
  const PAVE_MAT = /^terrain_/, PAVE_NOT = /^terrain_(ground|leaves|lantern|tile|fine|near|far)/;
  const prq = parseFloat(ctx.params.get('pmpaverough') ?? ''), paveRMin = Number.isFinite(prq) ? Math.max(0, Math.min(0.9, prq)) : 0;   // REVERT PASS: default .45 -> 0 (= stage 1; verify4 W5b g_hillSW lower-left treads 384,1216 near-black: rv1 @128 w0 71.3 / p50 61.6 = s0 (all my stage-2 off) 71.8 / 61.3, pavespec 1 alone 67.9 / 52.9); ?pmpaverough=.45 = cleanup   // f2: g_hillSW tread glint 4.0 -> 2.8 %, white streaks gone by eye
  // r7 s2 fix1 W10 (verifier: d07 trunk = smooth sage satin plates, p90 90 vs RT 74.5): the mean-map capture gives traced =
  // f(E[T]) / E[T] x T; where the live bark is mixed toward its CONSTANT moss / lichen colours (no bark texture left) that ratio
  // re-imposes the bark map's contrast on the moss: the raised plates (T ~ 1.5-2 E[T]) turn into pale sage lichen / moss plates.
  // capture.js records the constant-colour weight w per vertex; convert.js divides the tint by mix(1, rHi, w) (rHi = plate texel
  // brightness / E[T]): moss-covered plates come out at the live moss colour, crevices darker. ?pmbarkmoss=<k> (default 1, 0 = off).
  const bmk = parseFloat(ctx.params.get('pmbarkmoss') ?? ''), barkMossK = Number.isFinite(bmk) ? Math.max(0, Math.min(2, bmk)) : 1.5;   // fix2: 1 -> 1.5 (fx2 d07 trunk p90 82.2 vs line 79.4: the pale raised plates are the moss / lichen-weighted ones)
  // fix1: DEFAULT ON at .25,.9 (f2 d07 trunk p90 89.4 -> 83.2, mean 46.1 -> 38.5, RT 74.5 / 40.4; satin gone by eye); ?pmbarkmatte=0 = off
  const barkMatte = bmq === '0' ? null : { spec: Number.isFinite(bmv[0]) ? bmv[0] : 0.25, rmin: Number.isFinite(bmv[1]) ? bmv[1] : 0.9 };
  // r7 s2 fix2 W10 (verifier: olive-brown cast on the d07 / g_litter trunks, sat .29 vs RT .20, blue low; teal maple trunk at
  // g_nwBay): the /mix(1, rHi, w) divide is luminance-uniform (no hue change); the cast is the captured tint's own chroma (olive
  // moss / lichen mixes + the bark map) that the neutral sky reflection hid before spec x.25. ?pmbarkchroma=<k> (default .5,
  // 1 = fix1): captured bark tint -> luminance + (tint - luminance) x k (tree_bark_*, not the background billboards).
  const bcq = parseFloat(ctx.params.get('pmbarkchroma') ?? ''), barkChromaK = Number.isFinite(bcq) ? Math.max(0, Math.min(1, bcq)) : 0.5;   // x1: .7 -> sat .246, .55 -> .218 (RT .197)
  // ?pmbarkaok=<k> (default .7, 1 = fix1): exponent scale of the bark texture AO baked into the traced bark map (crevices too dark
  // since spec x.25 removed the neutral fill: d07 trunk p10 11.7 vs RT 15.1; the raised plates (AO ~1) keep their level)
  const bak = parseFloat(ctx.params.get('pmbarkaok') ?? ''), barkAOk = Number.isFinite(bak) ? Math.max(0.2, Math.min(1.5, bak)) : 0.7;
  // r7 s2 CLEANUP S4 (verifier W10: d07 trunk p90 81.2 vs line 79.7): ?pmbarkso=<e> (default 1 = fix2): the bark specular-occlusion layer
  // (specularIntensityMap alpha = AO^k) gets AO^(k x e), e.g. 2 = spec x AO^2 like the live plate tops under crown / SSAO occlusion
  const bso = parseFloat(ctx.params.get('pmbarkso') ?? ''), barkSOk = Number.isFinite(bso) ? Math.max(0.5, Math.min(4, bso)) : 1;
  // r7 s2 fix2 W8 (verifier: hill rock2 sky-lit top face mean +5 over RT; pondClient pale curb ring): ?pmrocktop=<k> (OPT-IN,
  // e.g. .1; default 0): captured procedural-rock albedo x (1 - k x smoothstep(.6, .9, n.y)) on sky-facing faces only.
  // CLEANUP S2 (A2 @128 'rt' = .1,.35,.8): hill rock2 hl 24.8 -> 15.3 % (BEFORE 19.0), mean 72.6 -> 71.9, rockTop mean 78.3 -> 77.0 (line 79.4),
  // g_hillSW rocks p90 117.5 -> 113.5 -> DEFAULT .1,.35,.8 (0 = fix2)
  const rtq = parseFloat(ctx.params.get('pmrocktop') ?? ''), rockTopK = Number.isFinite(rtq) ? Math.max(0, Math.min(0.6, rtq)) : 0.1;
  // r7 s2 CLEANUP S2: ?pmrocktop=<k>,<n0>,<n1> - band of the trim over n.y (default .6,.9 = fix2; the hill rock tops slope ~45 deg:
  // n.y ~.7 got only 2 % of k there, x1 rt08 mean -0.1)
  const rtv = (ctx.params.get('pmrocktop') || '').split(',').map(parseFloat), rockTopN = Number.isFinite(rtv[1]) && Number.isFinite(rtv[2]) && rtv[2] > rtv[1] ? [rtv[1], rtv[2]] : Number.isFinite(rtq) ? [0.6, 0.9] : [0.35, 0.8];   // x1: rock2 hl 19.5 -> 13.3 but rockTop hl 2.9 -> 3.6 (line 3), plinth -2 only -> opt-in
  // r7 s2 fix2 W5b (verifier: g_hillSW upper treads a pale satin sheet with pmpaverough .45, p90 150 vs RT 110): ?pmpavetop=<r>
  // (default .62, 0 = off): sky-facing step tops (terrain_step only since x1) get the floor r (blend over n.y .6 -> .9), the
  // other faces keep pmpaverough. ?pmlitterrough=<r> (default .6, 0 = off): roughness floor of the leaves.js litter cards
  // (terrain_leaves: live wet roughness .16 -> white leaf glints on the g_hillSW treads).
  const ptq = parseFloat(ctx.params.get('pmpavetop') ?? ''), paveTopRMin = Number.isFinite(ptq) ? Math.max(0, Math.min(0.95, ptq)) : 0;   // REVERT PASS: default .62 -> 0 (= stage 1, with pmpaverough); ?pmpavetop=.62 = cleanup
  const lrq = parseFloat(ctx.params.get('pmlitterrough') ?? ''), litterRMin = Number.isFinite(lrq) ? Math.max(0, Math.min(0.95, lrq)) : 0.6;
  // r7 s2 CLEANUP S3 (verifier: g_hillSW sunlit upper treads p90 158 vs BEFORE 135 / RT 110: the roughness floors (pmpaverough /
  // pmpavetop) turn the wet film's directional sky mirror into a broad lobe that adds the bright overcast sky everywhere at the
  // grazing view): ?pmpavespec=<k>[,all] (default 1 = off): terrain_step (',all': every paving material) specularIntensity x k.
  // A2 (@128) ps5a = .5,all: g_hillSW treads p90 157.3 -> 138.7 (BEFORE 134.9), glint 1.50 -> 1.31; westCourt path 84.3 -> 80.8; g_pebbleCourt
  // slab 84.6 -> 80.1 (p90 112 -> 99.9), no sheen by eye; A3 .35,all vs .5,all: g_hillSW treads p90 129.4 / 136.7 (line 135), upper treads
  // 114.2 / 120.6 (RT 96.6, closer by eye), g_pebbleCourt slab 76.3 / 77.4 (79.3) -> DEFAULT .35,all (?pmpavespec=1 = fix2)
  // REVERT PASS (verify4 W5a / W5b / G1: the cut took the night reflection of the hallFront landing slab, the client_cam0_14 ice-crack
  // detail and the only light of the shaded g_hillSW treads): DEFAULT BACK TO 1 (off); ?pmpavespec=.35,all = cleanup (client opt-in).
  const psq = (ctx.params.get('pmpavespec') || '1').split(','), paveSpecK = Number.isFinite(parseFloat(psq[0])) ? Math.max(0, Math.min(1, parseFloat(psq[0]))) : 1, paveSpecAll = psq[1] === 'all';
  // BARK AO: the tracer has no aoMap (three-gpu-pathtracer ignores it; capture.js whitens it). The live bark
  // (trees/tree_mats.js) multiplies its light by the ORM AO channel (trees/bark_tex.js: ao = mix(.32, 1, h) x mix(.55, 1, cav),
  // crevices 0.18-0.32) - normal-map crevices that no traced geometry can occlude: the traced trunks lost their cavity
  // darkening (verifier G1: d07 trunk +1.0 EV vs live at the plants' exposure, flat pale grey plates). The bark map is copied
  // into the tracer's arrays as map x AO^k, plus a specular-occlusion layer (alpha = AO^k; live computeSpecularOcclusion at
  // bark roughness ~1 = ao) used as specularIntensityMap (textures.js pmAOBake). Same UV space / transform required.
  const AO_BAKE = new Map();
  function aoBaked(src) {
    const m = src.map, a = src.aoMap;
    if ((m.channel ?? 0) !== (a.channel ?? 0)) return null;
    m.updateMatrix?.(); a.updateMatrix?.();
    if (!m.matrix.equals(a.matrix)) return null;
    const k = (src.aoMapIntensity ?? 1) * barkAOk;   // r7 s2 fix2 W10: ?pmbarkaok (crevices p10 11.7 vs RT 15.1)
    const key = m.uuid + ':' + a.uuid + ':' + k + ':' + barkSOk;
    let d = AO_BAKE.get(key);
    if (!d) {
      const mk = (mode) => {
        const t = new THREE.Texture();
        t.name = (m.name || 'bark') + (mode ? ':pmSpecOcc' : ':pmAO');
        t.image = { width: m.image?.width || 1024, height: m.image?.height || 1024 };   // size class only (never uploaded)
        t.colorSpace = mode ? THREE.NoColorSpace : m.colorSpace;
        t.wrapS = m.wrapS; t.wrapT = m.wrapT; t.flipY = m.flipY; t.channel = m.channel ?? 0;
        t.offset.copy(m.offset); t.repeat.copy(m.repeat); t.center.copy(m.center); t.rotation = m.rotation;
        t.matrixAutoUpdate = m.matrixAutoUpdate; t.matrix.copy(m.matrix);
        t.userData.pmAOBake = { map: m, ao: a, k: mode ? k * barkSOk : k, mode };   // cleanup S4: ?pmbarkso (spec occlusion AO^(k x e))
        return t;
      };
      d = { alb: mk(0), spec: mk(1) };
      AO_BAKE.set(key, d);
      stats.barkAO = (stats.barkAO || 0) + 1;
    }
    return d;
  }
  // r7 s3 M3 / M5 WOOD LOOK (client: white wax / "plastic painted with a wood-flavour coat"; scout_wax M3 / M5). The library woods
  // trace as one even satin sheet: MeshStandard clones at specularIntensity 1 (F90 1), roughness = vertex factor x ORM.g with a
  // +-0.03 ring term, no texture AO, flat (25-100 um relief, no plane / adze waviness), the hall furniture's coat on the VERTEX normal.
  // Wood materials (roughnessMap = a library '<wood_*>:orm' map, not bamboo) get a second block of variants (convert.js picks it
  // per vertex everywhere EXCEPT the study / desk room: x > HALL.center.x + studyScreen.xr - 0.03 inside the hall, the screen's
  // hall face excluded); the study keeps the original look exactly (the approved desk frame).
  //   ?pmwoodspec=<k>[,<kp>]  specularIntensity x k (pav_* corridor / pavilion woods x kp when given): F0 AND F90 (grazing rim)
  //   ?pmwoodgloss=<kr>,<ks>,<kao>  DERIVED ORM layer (textures.js pmWoodBake, replaces the ORM 1:1 in every wood variant, the
  //       original G channel kept): A = AO^kao x (1 - ks x d) (groove / latewood / pore specular occlusion, read as
  //       specularIntensityMap.a), d = darkness of the albedo against its ~2.5 cm mean + the depth of the relief below its mean;
  //       ptshader 33: roughness x (1 + kr x (1 - A)) on flagged materials (iridescenceThicknessRange[0] = -1; iridescence is 0).
  //   ?pmwoodnrm=<kN>,<kW>  normalScale x kN (library relief) + plane / adze waviness (5-8 cm cells across the grain, ~1.5 deg)
  //       and an along-grain brush ripple (~9 mm, ~0.5 deg) baked as tangent slopes into the derived layer's R / B, x kW in
  //       ptshader 33 (furniture woods at 0.4 x the slope).
  //   ?pmccgrain=1[,ir]  coated hall furniture (ih_*: clearcoat > 0): coat roughness >= .35 x (1 + kr x (1 - A)) via
  //       clearcoatRoughnessMap = the derived layer, coat normal = the wood normal map x .4 + the waviness (the varnish follows
  //       the planed grain); ',ir' = also the desk-room ir_* coats in the study (opt-in, moves the desk).
  const wsq = (PTS.waxParam(ctx.params, 'pmwoodspec') || '').split(',').map(parseFloat);
  // '0' (or any value <= 0) = off (k 1), like every other wax switch
  const woodSpecK = Number.isFinite(wsq[0]) && wsq[0] > 0 ? Math.min(1, wsq[0]) : 1, woodSpecKp = Number.isFinite(wsq[1]) && wsq[1] > 0 ? Math.min(1, wsq[1]) : woodSpecK;
  const wgq = (PTS.waxParam(ctx.params, 'pmwoodgloss') || '').split(',').map(parseFloat);
  const woodGloss = Number.isFinite(wgq[0]) && wgq.some((v) => v > 0) ? { kr: Math.max(0, wgq[0]), ks: Number.isFinite(wgq[1]) ? Math.max(0, Math.min(1, wgq[1])) : 0.6, kao: Number.isFinite(wgq[2]) ? Math.max(0, Math.min(4, wgq[2])) : 1.5 } : null;
  const wnq = (PTS.waxParam(ctx.params, 'pmwoodnrm') || '').split(',').map(parseFloat);
  const woodNrm = Number.isFinite(wnq[0]) && wnq.some((v) => v > 0) ? { kN: Math.max(0, Math.min(6, wnq[0])), kW: Number.isFinite(wnq[1]) ? Math.max(0, Math.min(4, wnq[1])) : 1 } : null;
  const ccq = (PTS.waxParam(ctx.params, 'pmccgrain') || '').split(',');
  const ccGrain = ccq[0] === '1' ? { ir: ccq.includes('ir'), floor: 0.35, nrm: 0.4 } : null;
  const woodDerived = !!(woodGloss || woodNrm);
  const woodOn = woodDerived || woodSpecK < 1 || woodSpecKp < 1 || !!ccGrain;
  const FURN_WOOD = /^wood_(zitan|huanghuali|jumu)$/;
  /** library recipe name of a wood material ('wood_frame', ...) or null */
  function woodOf(src) {
    if (!woodOn || !src || src.alphaTest > 0 || src.transmission > 0) return null;
    const m = /^(wood_[a-z]+):orm$/.exec(src.roughnessMap?.name || '');
    if (!m || m[1] === 'wood_bamboo' || !WOOD_RECIPES[m[1]]?.wood) return null;
    return m[1];
  }
  const WOOD_BAKE = new Map();
  /** derived ORM layer of a wood material (same size / UV space as the ORM; textures.js pmWoodBake) */
  function woodBaked(src, lib) {
    const o = src.roughnessMap, m = src.map;
    if (!o || !m || (m.channel ?? 0) !== (o.channel ?? 0)) return null;
    m.updateMatrix?.(); o.updateMatrix?.();
    if (!m.matrix.equals(o.matrix)) return null;
    // one derived layer per ORM (the texture-array layer count stays exactly the stage-2 one): clones that re-tint the map (3
    // wood_panel maps share one ORM) take the darkness pattern of the first map - same recipe, same figure
    const key = o.uuid;
    let t = WOOD_BAKE.get(key);
    if (!t) {
      const e = WOOD_RECIPES[lib];
      t = new THREE.Texture();
      t.name = lib + ':pmWoodORM';
      t.image = { width: o.image?.width || e.res[0], height: o.image?.height || e.res[1] };   // size class only (never uploaded)
      t.colorSpace = o.colorSpace;
      t.wrapS = o.wrapS; t.wrapT = o.wrapT; t.flipY = o.flipY; t.channel = o.channel ?? 0;
      t.offset.copy(o.offset); t.repeat.copy(o.repeat); t.center.copy(o.center); t.rotation = o.rotation;
      t.matrixAutoUpdate = o.matrixAutoUpdate; t.matrix.copy(o.matrix);
      const furn = FURN_WOOD.test(lib);
      t.userData.pmWoodBake = { orm: o, map: m, scale: e.scale.slice(), hr: (e.fin?.hr || [-0.005, 0.005]).slice(), hasH: !!o.userData?.mlibHeight,
        ks: woodGloss ? woodGloss.ks : 0, kao: woodGloss ? woodGloss.kao : 0, wav: woodNrm ? woodNrm.kW * (furn ? 0.4 : 1) : 0, seed: Object.keys(WOOD_RECIPES).indexOf(lib) + 1, furn };
      if (o.userData?.pmBigReserve) t.userData.pmBigReserve = true;
      WOOD_BAKE.set(key, t);
      (stats.woodBake ||= []).push(lib);
    }
    return t;
  }
  /** r7 s3: the derived (hall / corridor) look of a wood stand-in q (a clone of variant k of the slot) */
  function woodify(q, src, lib) {
    const k = /^pav_/.test(src.name || '') ? woodSpecKp : woodSpecK;
    if (k < 1) q.specularIntensity *= k;
    const d = woodDerived ? woodBaked(src, lib) : null;
    if (d) {
      q.roughnessMap = d;
      if (woodGloss) q.specularIntensityMap = d;
      q.iridescence = 0; q.iridescenceThicknessRange = [-1 - (woodGloss ? woodGloss.kr : 0), q.iridescenceThicknessRange[1]];   // ptshader 33 flag + kr (the thickness minimum is never read)
      if (woodNrm && q.normalMap) q.normalScale.multiplyScalar(woodNrm.kN);
    }
    if (ccGrain && q.clearcoat > 0 && /^ih_/.test(src.name || '')) {
      q.clearcoatRoughness = Math.max(q.clearcoatRoughness, ccGrain.floor);
      if (d) q.clearcoatRoughnessMap = d;
      if (src.normalMap) { q.clearcoatNormalMap = src.normalMap; q.clearcoatNormalScale.copy(src.normalScale || new THREE.Vector2(1, 1)).multiplyScalar(ccGrain.nrm); }
      stats.ccGrain = (stats.ccGrain || 0) + 1;
    }
    q.userData.pmWood = lib;
  }
  // r7 s3 M4 DE-PERFECTION (photomode/deperfpt.js, ptshader 35): the material's round-4 GRIME parameters (library uniforms mlGrime /
  // mlGrime2 / mlGroundY / mlSkyCfg.y) encoded into fields the tracer leaves inert on opaque non-leaf materials, read PER HIT.
  //   ?pmdpgrime=1  streaks, splash band, ORM cavity dirt, moss in cavities, ledge dust;  ?pmdplitter=1  leaf litter (MLIB_LITTER mats)
  //   ?pmdpk=<streak>,<splash>,<cavity>,<moss>,<dust>,<litter>  multipliers (default 1 each; A/B)
  // Not for desk-room cameras (studyCamProtect: the approved desk keeps the stage-2 look).
  const dpGrimeOn = ['1', 'on'].includes(PTS.dpParam(ctx.params, 'pmdpgrime') || '') || parseFloat(PTS.dpParam(ctx.params, 'pmdpgrime')) > 0;
  const dpLitterOn = ['1', 'on'].includes(PTS.dpParam(ctx.params, 'pmdplitter') || '') || parseFloat(PTS.dpParam(ctx.params, 'pmdplitter')) > 0;
  const dpkq = (ctx.params.get('pmdpk') || '').split(',').map(parseFloat), dpK = [0, 1, 2, 3, 4, 5].map((i) => (Number.isFinite(dpkq[i]) ? Math.max(0, dpkq[i]) : 1));
  const dpCam = ctx.camera ? new THREE.Vector3().setFromMatrixPosition(ctx.camera.matrixWorld) : null;
  const dpStudy = PTS.studyCamProtect(ctx.params, dpCam);
  function grimeEncode(p, src) {
    if ((!dpGrimeOn && !dpLitterOn) || dpStudy) return;
    if (src.alphaTest > 0 || src.transmission > 0 || (src.sheen || 0) > 0) return;
    const u = compiledUniforms(src), g = u?.mlGrime?.value, g2 = u?.mlGrime2?.value;
    if (!g || !g2) return;
    const interior = (u.mlSkyCfg?.value?.y ?? 0) > 0.5, gY = Math.max(-49, Math.min(49, u.mlGroundY?.value ?? 0));
    const litterOK = /ml2?:[A-Za-z]*Jj/.test(libFlags(src)._key || '');
    const ormLib = src.roughnessMap?.userData?.mlibHeight !== undefined && !(woodDerived && woodOf(src));
    const v = {
      streak: dpGrimeOn && !interior ? g.x * dpK[0] : 0, splash: dpGrimeOn ? g.y * dpK[1] : 0, cavity: dpGrimeOn && ormLib ? g.z * dpK[2] : 0,
      moss: dpGrimeOn ? g.w * dpK[3] : 0, dust: dpGrimeOn ? g2.x * dpK[4] : 0, litter: dpLitterOn && litterOK ? g2.y * g2.z * dpK[5] : 0,
    };
    if (!(v.streak + v.splash + v.cavity + v.moss + v.dust + v.litter > 0)) return;
    const c = (x) => 0.25 + 0.2 * Math.min(1.2, Math.max(0, x));
    p.attenuationColor.setRGB(interior ? 0.1 : c(v.streak), c(v.splash), c(v.cavity));
    p.attenuationDistance = Infinity;
    p.sheen = 0; p.sheenRoughness = 1; p.sheenColorMap = null;
    p.sheenColor.setRGB(v.moss, Math.round((gY + 50) * 100) + Math.min(0.99, Math.max(0, v.dust)), v.litter);
    stats.dpGrime = (stats.dpGrime || 0) + 1;
    if (v.litter > 0) stats.dpLitter = (stats.dpLitter || 0) + 1;
  }
  // ?pmdpwall (deperfpt.js PM_WALL_GLSL): the garden plaster (walls module patchPlaster: uniforms uWKind / uWDrip) flagged
  // attenuationColor = (.55, .25 + .5 x kind, .25 + .2 x lanes), sheenColor = (lip, mottle / drift, repairs);
  // ?pmdpwk=<lanes>,<lip>,<mottle>,<repairs> multipliers (default 1 each). The capture drops the same terms (capture.js).
  const dpWallOn = (() => { const w = PTS.dpParam(ctx.params, 'pmdpwall'); return !!w && w !== '0'; })();
  const dpwq = (ctx.params.get('pmdpwk') || '').split(',').map(parseFloat), dpWK = [0, 1, 2, 3, 4].map((i) => (Number.isFinite(dpwq[i]) ? Math.max(0, dpwq[i]) : 1));   // lanes, lip, mottle, repairs, curtain
  function wallEncode(p, src) {
    if (!dpWallOn || dpStudy) return;
    // the program key, not the compiled uniforms: a wall culled in the live view was never compiled, but the capture still drops the
    // terms from it (capture.js matches the same patchPlaster source); lattice strips = kind 1 (uWKind; else their 3 mm arris radius)
    if (!(libFlags(src)._key || '').includes('|wallsPlaster5')) return;
    if (src.alphaTest > 0 || src.transmission > 0 || (src.sheen || 0) > 0) return;
    const u = compiledUniforms(src);
    const kind = u?.uWKind ? (u.uWKind.value > 0.5 ? 1 : 0) : ((src.userData?.edge?.r ?? 1) < 0.005 ? 1 : 0);
    p.attenuationColor.setRGB(0.55, 0.25 + 0.5 * kind + 0.1 * Math.min(2, dpWK[4]), 0.25 + 0.2 * Math.min(1.2, dpWK[0]));
    p.attenuationDistance = Infinity;
    p.sheen = 0; p.sheenRoughness = 1; p.sheenColorMap = null;
    p.sheenColor.setRGB(dpWK[1], dpWK[2], dpWK[3]);
    stats.dpWall = (stats.dpWall || 0) + 1;
  }
  // r7 s3 deperf #8 (?pmdpedge, DEFAULT OFF; ptshader 37 / deperfpt.js PM_EDGE_GLSL): the library EDGE (worn / chipped / bevelled arris,
  // handled band, concave crease dirt) per hit. Captured, opaque, non-emissive, non-metal, non-leaf / moss stand-ins of EDGE ('B') materials
  // get si.edgePack (convert.js packs mlEdge.xyz into their translucency / metal / emission halves) and the material's EDGE uniforms
  // quantised into fields inert on them: emissive.rgb = K (r .15 mm | bevel | wear | chip x .05), C (dirt reach .5 mm | tone | amount |
  // rough delta), H (hand | tone | nose | dirt rough) as integers with emissiveIntensity 0; iridescenceIOR = 2 + tint bits / 2^22 (the flag;
  // iridescence 0); metalness = groundY + 100 (the program forces 0). Only when this page's program has patch 37 and the capture drops
  // EDGE (?pmdpcap all / edge); not for desk-room cameras. ?pmdpek=<bevel>,<wear>,<chip>,<dirt>,<hand> multipliers (A/B).
  const dpEdgeOn = (() => { const v = PTS.dpParam(ctx.params, 'pmdpedge'), c = PTS.dpParam(ctx.params, 'pmdpcap'); return !!v && v !== '0' && !!c && c !== '0' && c !== 'grime'; })() && PTS.dpEdgeCompiled() && !dpStudy;
  const dpekq = (ctx.params.get('pmdpek') || '').split(',').map(parseFloat), dpEK = [0, 1, 2, 3, 4].map((i) => (Number.isFinite(dpekq[i]) ? Math.max(0, dpekq[i]) : 1));
  function edgeEncode(p, src, trans, emissive, metal) {
    if (!dpEdgeOn || trans !== 0 || emissive || metal || isMoss(src) || !libFlags(src).B) return false;
    if (src.alphaTest > 0 || src.transmission > 0 || (src.sheen || 0) > 0 || p.emissiveIntensity > 0) return false;
    const u = compiledUniforms(src), K = u?.mlEdgeK?.value, T = u?.mlEdgeT?.value, C = u?.mlEdgeC?.value, H = u?.mlEdgeH?.value;
    if (!K || !T || !C || !H) { stats.dpEdgeMiss = (stats.dpEdgeMiss || 0) + 1; return false; }   // never compiled in the live view
    const q = (x, lo, st, bits) => Math.max(0, Math.min((1 << bits) - 1, Math.round((x - lo) / st)));
    p.emissive.setRGB(q(K.x, 0, 0.00015, 8) + q(K.y * dpEK[0], 0, 0.05, 5) * 256 + q(K.z * dpEK[1], 0, 0.05, 5) * 8192 + q(K.w * dpEK[2], 0, 0.05, 5) * 262144,
      q(C.x, 0, 0.0005, 7) + q(C.y, 0.4, 0.01, 6) * 128 + q(C.z * dpEK[3], 0, 0.05, 5) * 8192 + q(C.w, -0.16, 0.005, 6) * 262144,
      q(H.x * dpEK[4], 0, 0.05, 5) + q(H.y, 0.6, 0.01, 6) * 32 + q(H.z, 0, 0.1, 5) * 2048 + q(H.w, 0, 0.01, 5) * 65536);
    p.emissiveIntensity = 0; p.emissiveMap = null;
    p.iridescence = 0; p.iridescenceMap = null; p.iridescenceIOR = 2 + (q(T.x, 0.8, 0.01, 7) + q(T.y, 0.8, 0.01, 7) * 128 + q(T.z, 0.8, 0.01, 7) * 16384) / 4194304;
    p.metalness = 100 + Math.max(-49, Math.min(49, u.mlGroundY?.value ?? 0)); p.metalnessMap = null;
    p.sheenRoughness = 1;   // the leaf checks (sheenRoughness < 1) never see them
    stats.dpEdge = (stats.dpEdge || 0) + 1;
    return true;
  }
  // r7 s3 deperf #14 (?pmdphall=1, parity ARCH-08 / ARCH-16; DEFAULT OFF, not for desk-room cameras): the hall's RT texel remaps as
  // derived layers (textures.js pmLacqBake / pmDespeckBake): hall_frame chestnutLacquer (program key 'hfwood2|grain,sat,craze,tint')
  // and hall_joinery lacquerJ (userData.hjLacquer: grain, sat, craze, uvm) -> figure compressed toward its mip-8 mean, desaturated,
  // lacquer crazing (+ the frame's seasoning checks); the 金砖 floor despeck ('|hjpolD') -> albedo within +-9 % of its mip-3 mean and
  // the normal map 1.5 mips softer. The capture (white map) keeps the tint and the vertex colours.
  const dpHallOn = (() => { const v = PTS.dpParam(ctx.params, 'pmdphall'); return !!v && v !== '0'; })() && !dpStudy;
  const HALL_BAKE = new Map();
  function hallDerived(m, tag, ud, ns = false) {
    const key = m.uuid + ':' + tag;
    let t = HALL_BAKE.get(key);
    if (!t) {
      t = new THREE.Texture();
      t.name = (m.name || 'hall') + ':pm' + tag.split(':')[0];
      t.image = { width: m.image?.width || 1024, height: m.image?.height || 1024 };   // size class only (never uploaded)
      t.colorSpace = ns ? THREE.NoColorSpace : m.colorSpace;
      t.wrapS = m.wrapS; t.wrapT = m.wrapT; t.flipY = m.flipY; t.channel = m.channel ?? 0;
      t.offset.copy(m.offset); t.repeat.copy(m.repeat); t.center.copy(m.center); t.rotation = m.rotation;
      t.matrixAutoUpdate = m.matrixAutoUpdate; t.matrix.copy(m.matrix);
      Object.assign(t.userData, ud);
      HALL_BAKE.set(key, t);
      stats.dpHall = (stats.dpHall || 0) + 1;
    }
    return t;
  }
  function hallEncode(p, src) {
    if (!dpHallOn || !src.map || src.alphaTest > 0) return;
    const k = libFlags(src)._key || '';
    const hf = k.match(/\|hfwood2\|([-\d.]+),([-\d.]+),([-\d.]+)/), hj = src.userData?.hjLacquer?.uHJLq?.value;
    if (hf) { const [g, s, c] = hf.slice(1, 4).map(parseFloat); p.map = hallDerived(src.map, `Lacq:${g}:${s}:${c}:0`, { pmLacqBake: { map: src.map, grain: g, sat: s, craze: c, kind: 0, uvm: 2 } }); return; }
    if (hj) { p.map = hallDerived(src.map, `Lacq:${hj.x}:${hj.y}:${hj.z}:1:${hj.w}`, { pmLacqBake: { map: src.map, grain: hj.x, sat: hj.y, craze: hj.z, kind: 1, uvm: hj.w } }); return; }
    if (k.includes('|hjpolD')) {
      p.map = hallDerived(src.map, 'Despeck:0', { pmDespeckBake: { map: src.map, mode: 0 } });
      if (src.normalMap) p.normalMap = hallDerived(src.normalMap, 'DespeckN:1', { pmDespeckBake: { map: src.normalMap, mode: 1 } }, true);
    }
  }
  // r7 s3 deperf (client 11-05, DEFAULT OFF, not for desk-room cameras): ?pmfurn=<k> FURNITURE COLOUR toward RT. Since the wax track the
  // hall furniture (ih_wood_zitan / huanghuali / jumu; the rooms' ir_ clones too) reads more orange and saturated than RT (hallInterior
  // table-leg sat .93 vs RT .87; s3_hallWall chair r/g 3.89 vs 2.92, b/r .08 vs .19; table r/g 2.58 vs 2.12, b/r .13 vs .24). One
  // luma-preserving desaturation of the FINAL albedo to s = 1 - .25 k puts r/g and b/r onto RT's together (sRGB estimate: s ~.75 for
  // both chair and table). Carrier: a derived map (textures.js pmFurnBake: map' = desat(tint x map) / tint; the tint = material colour
  // x the rooms' uIrAlb, which the capture carries per vertex). Specular, roughness and coat are untouched (no sheen comes back).
  // 2026-11-06 00:32Z client: DEFAULT ON k 1 (?pmfurn=0 restores)
  const furnK = (() => { const v = parseFloat(ctx.params?.get?.('pmfurn') ?? ''); return Number.isFinite(v) ? Math.max(0, Math.min(2, v)) : 1; })();
  const FURN_MAT = /^(ih_wood_(zitan|huanghuali|jumu)|ir_(hhl|zitan|jumu))$/;
  function furnEncode(p, src) {
    if (!(furnK > 0) || dpStudy || !src.map || p.map !== src.map || src.alphaTest > 0 || !FURN_MAT.test(src.name || '')) return;
    const a = src.userData?.irU?.uIrAlb?.value, ia = a && a.w !== 0 ? [a.x, a.y, a.z] : [1, 1, 1];
    const c = src.color || { r: 1, g: 1, b: 1 };
    const t = [c.r * ia[0], c.g * ia[1], c.b * ia[2]].map((v) => Math.max(1e-3, v));
    const mx = Math.max(...t), tn = t.map((v) => +(v / mx).toFixed(4)), s = +(1 - 0.25 * furnK).toFixed(4);
    p.map = hallDerived(src.map, `Furn:${s}:${tn.join(',')}`, { pmFurnBake: { map: src.map, sat: s, tint: tn } });
    (stats.dpFurn ||= []).push(src.name + ' s' + s + ' t' + tn.join(','));
  }
  // r7 s3 deperf (client 11-05, DEFAULT OFF, not for desk-room cameras): ?pmfloorsheen=<k> the hall 金砖 floor (hall_joinery mTile, program
  // key '|hjpolD') reads as an even matte grey; burnished 金砖 has a soft, broken sheen that faintly mirrors the bright doorway. The
  // stand-in roughness x (1 - .45 k) (k <= 1.5) on top of the captured per-vertex roughness (per-tile 桐油 sheen / waxed traffic paths,
  // hjPol) and the ORM texel: the sheen stays tile-by-tile broken; the normal map is read 1.5 mips softer like RT's despeck (the pits
  // do not sparkle). Albedo untouched (stays dark). Applied to every variant of the slot after the capture branch set roughness 1.
  // d9 (s3_hallDoor, pinned clock): k 1 / 1.5 give the soft broken doorway reflection but lift the floor ~x1.2 (/gain and /ref agree) while
  // RT's floor is darker -> the oiled tile's diffuse is darkened with it: albedo x (1 - d), d = .18 k by default (?pmfloorsheen=<k>,<d>).
  const fsq = String(ctx.params?.get?.('pmfloorsheen') ?? '').split(',');
  // 2026-11-06 00:32Z client: DEFAULT ON k 1 (?pmfloorsheen=0 restores)
  const floorK = (() => { const v = parseFloat(fsq[0]); return Number.isFinite(v) ? Math.max(0, Math.min(1.5, v)) : 1; })();
  const floorDark = (() => { const v = parseFloat(fsq[1]); return Number.isFinite(v) ? Math.max(0, Math.min(0.5, v)) : 0.18 * floorK; })();
  // 2026-11-07 (verification G3 FAIL s4_colBase: thin WHITE LINES along the porch tile joints / the floor's front arris): mTile serves the
  // hall INTERIOR floor (tileI: main.js interiorVariant clone, userData.isInteriorVariant) AND the exterior porch floor (tileE: the original
  // material), so the sheen above also reached the porch, where the glossier tile turns every camera-facing joint face and the front
  // arris into a mirror of the open sky (lines 188-214 vs RT 135-147; tile tops x.80 = floorDark .18). ?pmfloorint=1: interior floor only
  // (the porch keeps the plain capture). DEFAULT OFF during the freeze: absent / '0' = both floors (unchanged).
  const floorIntOnly = ctx.params?.get?.('pmfloorint') !== '0';   // 2026-11-07 DEFAULT ON (post-freeze batch, planner; d16 A/B)
  function floorEncode(q, src) {
    if (!(floorK > 0) || dpStudy || !q || !(libFlags(src)._key || '').includes('|hjpolD')) return;
    const inside = !!src.userData?.isInteriorVariant;
    if (floorIntOnly && !inside) { (stats.dpFloor ||= []).push((src.name || '?') + ' (ext-skip)'); return; }
    q.roughness *= 1 - 0.45 * floorK;
    if (floorDark > 0) q.color.multiplyScalar(1 - floorDark);   // the capture keeps the tint per vertex; material colour multiplies it
    if (src.normalMap && q.normalMap === src.normalMap) q.normalMap = hallDerived(src.normalMap, 'DespeckN:1', { pmDespeckBake: { map: src.normalMap, mode: 1 } }, true);
    (stats.dpFloor ||= []).push((src.name || '?') + (inside ? ' (int)' : ' (ext)') + ' r' + q.roughness.toFixed(3) + ' d' + floorDark.toFixed(3));
  }
  // r7 s3 deperf 38 (parity #2 g_hillSW wet treads, planner-approved, DEFAULT OFF; ptshader patch 38, compiled only with ?pmdpwetn /
  // ?pmdpwetenv in the page URL): the wet-top stand-ins (= convert.js paveWetOf: terrain_* stone / paving / step with userData.wetTop,
  // not ground / leaves / lantern / tile / fine / near / far) carry k_n in iridescenceThicknessMaximum (10 + 20 k_n, < 99.5 = the flag)
  // and k_spec / k_diff in iridescenceThicknessMinimum (1 + 100 k_spec + 100000 k_diff); iridescence 0, so the BSDF never reads them.
  // k values are read per build (?pmdpwetn=<k_n>, ?pmdpwetenv=<k_spec>[,<k_diff>]), so one page can sweep them.
  const wetCompiled = PTS.dpWetCompiled();
  const wetN = (() => { const v = parseFloat(ctx.params?.get?.('pmdpwetn') ?? ''); return Number.isFinite(v) ? Math.max(0, Math.min(2, v)) : 0.4; })();   // default 0.4 (post-freeze flip, re-checked under sun split 0.9)
  const wetE = (() => { const v = String(ctx.params?.get?.('pmdpwetenv') ?? '').split(',').map(parseFloat); return [0, 1].map((i) => (Number.isFinite(v[i]) ? Math.max(0, Math.min(2, v[i])) : [0.35, 0.8][i])); })();   // default k_spec 0.35, k_diff 0.8
  const wetS = (() => { const v = parseFloat(ctx.params?.get?.('pmdpwetsun') ?? ''); return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 1; })();   // 38 S: sun specular weight
  const WET_TOP = (m) => !!m && /^terrain_/.test(m.name || '') && !/^terrain_(ground|leaves|lantern|tile|fine|near|far)/.test(m.name) && !!m.userData?.wetTop;
  function wetEncode(q, src) {
    if (!wetCompiled || !q || dpStudy || !WET_TOP(src) || (wetN === 1 && wetE[0] === 1 && wetE[1] === 1 && wetS === 1)) return;
    q.iridescence = 0;
    q.iridescenceThicknessRange = [1 + Math.round(wetE[0] * 100) + Math.round(wetE[1] * 100) * 1000, 10 + Math.round(wetN * 20) + Math.round(wetS * 100) / 1000];   // + k_sun / 10 in the fraction (38 S)
    (stats.dpWet ||= []).push((src.name || '?') + ' ' + q.iridescenceThicknessRange.join('/'));
  }
  // r7 s3 deperf (parity #10 A, ?pmleafnrm=1, DEFAULT OFF; parity's photomode/leafnrm.js): the tree leaves' live NORMAL ATLAS (uLeafNrm,
  // a uniform the stand-in never had) as a standard tangent-space normal map: per-leaf tilt + vein relief; normalScale = the live uNrmScale.
  // The handler asks for tangents (classify std). Leaf roughness floor / tint lobes unchanged.
  const leafNrm = leafNrmOn(ctx.params);
  function leafNrmEncode(p, src) {
    const LU = leafNrm && /^tree_leaf/.test(src.name || '') ? src.userData?.leafUniforms : null;
    if (!LU?.uLeafNrm?.value) return;
    const n = leafNormalMap(LU.uLeafNrm.value);
    if (!n) return;
    p.normalMap = n;
    const s = LU.uNrmScale?.value ?? 0.9;
    p.normalScale.set(s, s);
    stats.leafNrm = (stats.leafNrm || 0) + 1;
  }
  // r7 s3 deperf (contact #7, ?ctrockpt=1, DEFAULT OFF; contact rockery.js / contact/rockrelief.js): the 'tri' rocks with
  // userData.pmRockPT = { noLibNormal, relief: { normalMap, cavityMap, tileM, strength } | null }: (1) noLibNormal drops the library pit
  // map (RT replaces it by the geometry normal); (2) the relief normal map (RGBA8 tangent space) tiled every tileM metres (the tri
  // path's uv is in world metres: repeat 1 / tileM), normalScale = strength; (3) the cavity (R: 1 open .. ~.55 deep) multiplied into the
  // albedo as a derived layer at the library map's period (textures.js pmCavBake, cavity repeated k = library tile / tileM times), clamped
  // >= .55 (a deep pit is never black). The far rock variant (rockFade) keeps the relief strength.
  // 2026-11-06 (contact request, planner: v2 = parity fix, DEFAULT ON after the freeze via contact's ROCKPT_ON flip): the branch runs unless
  // ?ctrockpt=0 - behaviour-neutral until then, pmRockPT only exists on pages whose rockery.js baked it (contact/rockrelief.js ROCKPT_ON)
  const rockPT = ctx.params?.get?.('ctrockpt') !== '0';
  const ROCK_N = new Map();
  function rockReliefEncode(p, src) {
    const R = rockPT ? src.userData?.pmRockPT : null;
    if (!R) return;
    if (R.noLibNormal) p.normalMap = null;
    const rel = R.relief || null, tile = rel?.tileM > 0 ? rel.tileM : 0.5;
    if (rel?.normalMap) {
      let n = ROCK_N.get(rel.normalMap);
      if (!n) { n = rel.normalMap.clone(); n.wrapS = n.wrapT = THREE.RepeatWrapping; n.repeat.set(1 / tile, 1 / tile); n.offset.set(0, 0); n.matrixAutoUpdate = true; n.updateMatrix(); n.needsUpdate = true; n.name = (rel.normalMap.name || 'rockRelief') + ':pmTile'; ROCK_N.set(rel.normalMap, n); }
      p.normalMap = n;
      const s = rel.strength ?? 1;
      p.normalScale.set(s, s);
      if (p.userData.pmRockOrig) p.userData.pmRockOrig.ns = p.normalScale.clone();
    }
    if (rel?.cavityMap && p.map) {
      const m = p.map;
      m.updateMatrix?.();
      const kx = Math.max(1, Math.round(1 / Math.max(1e-6, Math.abs(m.repeat?.x || 1)) / tile)), ky = Math.max(1, Math.round(1 / Math.max(1e-6, Math.abs(m.repeat?.y || 1)) / tile));
      p.map = hallDerived(m, `Cav:${kx}:${ky}`, { pmCavBake: { map: m, cav: rel.cavityMap, k: [kx, ky], floor: 0.55 } });
    }
    (stats.rockPT ||= []).push((src.name || '?') + (R.noLibNormal ? ' noLib' : '') + (rel ? ' relief t' + tile : ''));
  }
  /** r7 s3: append the derived variant block to a wood slot (variants base .. base+n-1 -> base+n .. base+2n-1) */
  function addWoodVariants(src, info) {
    const lib = woodOf(src);
    if (!lib) return;
    const n = info.variants, at = materials.length;
    if (info.base + n !== at) return;   // the slot's block must be the last one added
    for (let i = 0; i < n; i++) {
      const m = materials[info.base + i], q = m.clone();
      if (m.castShadow === false) q.castShadow = false;
      woodify(q, src, lib);
      add(q);
    }
    // ',ir': the desk-room pieces get the coat floor in the study variant too (opt-in A/B)
    if (ccGrain?.ir && /^ir_/.test(src.name || '')) for (let i = 0; i < n; i++) { const m = materials[info.base + i]; if (m.clearcoat > 0) m.clearcoatRoughness = Math.max(m.clearcoatRoughness, ccGrain.floor); }
    info.woodOff = n; info.variants = 2 * n;
    stats.wood = (stats.wood || 0) + 1;
    (stats.woodLibs ||= {})[lib] = (stats.woodLibs[lib] || 0) + 1;
    stats.woodOpt = { spec: [woodSpecK, woodSpecKp], gloss: woodGloss, nrm: woodNrm, cc: ccGrain };
  }
  // r7 P7 / P5 (d07 'pale epoxy ground'): the live moss carpet does NOT alpha-test its map alpha against 0.5: plants/ground.js
  // erodes it per vertex, a = clamp( ( H - mossA.y - ( 1 - mossA.x ) x 0.95 ) x 14 + 0.5 ), i.e. a texel shows where its shoot
  // height H >= T = shell level + ( 1 - coverage ) x 0.95 (base shell at full coverage: T = 0, solid carpet). The tracer tested
  // H >= 0.5 on every shell (the atlas H is mostly 0.2-0.4: 5.5 % of texels) -> 95 % of the carpet missing, the pale wet terrain
  // bake showing through. Shell variants: MOSS_K copies of the material with alphaTest = k / (K - 1) (k = 0: 1e-3), picked per
  // vertex (triangle) from T (convert.js prepareStd mossT). ?pmmossshell=0 = the single 0.5 threshold.
  const mossShell = ctx.params.get('pmmossshell') !== '0';
  const MOSS_K = 13;
  const isMoss = (src) => (src.alphaTest || 0) > 0 && MATTE_CARDS.test(src.name || '') && (src.userData?.plUniforms?.plMoss?.value ?? 0) > 0.5;
  const shellOf = (src) => mossShell && isMoss(src);
  const addShells = (p) => { if (mossNoShadow) p.castShadow = false; const b = add(p); p.alphaTest = 1e-3; for (let k = 1; k < MOSS_K; k++) { const q = p.clone(); q.alphaTest = k / (MOSS_K - 1); if (p.castShadow === false) q.castShadow = false; add(q); } stats.mossShells = MOSS_K; return b; };
  // r7 s2 W2 (r7_s2_pt_surf; client: "pt 版本的地面光秃秃"): the shell copies above pick ONE threshold per triangle (25 cm terrain
  // grid) -> rectangular moss tiles, stair-stepped edges, dark step lines. PER-HIT coverage: ONE moss material whose alphaTest is
  // the sentinel MOSS_AT (2^-12, exact in float32) asks ptshader's pmAlphaReject to test H < T(hit) with T = the live threshold
  // lev + (1 - cov) x 0.95 interpolated from the vertices (convert.js writes it into the emission-mask channel; the moss is
  // not emissive). Only when the shader has the hook (ptshader.js PM_MOSS_HIT); otherwise the shells stay. ?pmmosshit=0 = shells.
  // Colour (?pmmossv2=0 = stage 1 for all of W2): plH fix (MOSS_EH above), olive gains ?pmmosstint=r,g,b (x the tint),
  // gap texels filled ?pmmossfill=<k>.
  const mossV2 = ctx.params.get('pmmossv2') !== '0';
  const MOSS_AT = 2 ** -12;
  const mossHit = mossV2 && mossShell && Number(PTS.PM_MOSS_HIT) > 0 && ctx.params.get('pmmosshit') !== '0';
  const mtg = (ctx.params.get('pmmosstint') || '').split(',').map(parseFloat);
  // default olive gains (a1, d07 near moss): x (1, .97, 1.5) moved b/g .30 -> .38, sat .71 -> .62 (target b/g >= .42, sat <= .58,
  // RT .445 / .555); r, g x ~1.07 undo the plH luminance drop (.915 / .933) - the live moss is lifted by its grey sheen /
  // clear-coat veil, which the matte traced moss (pmmossmatte) does not have
  const mossGain = mtg.length === 3 && mtg.every((x) => Number.isFinite(x) && x > 0 && x < 4) ? mtg : [1.08, 1.06, 1.9];
  // fix2: default .3 -> 0 (verifier: near moss still softer than BEFORE; with no moss shadows the gap texels are the live dark
  // gaps between the shoots, not black holes; the mip-matched coverage below shows them at distance like the live mip average)
  const mfk = parseFloat(ctx.params.get('pmmossfill') ?? ''), mossFillK = Number.isFinite(mfk) ? Math.max(0, Math.min(1, mfk)) : 0;
  // r7 s2 fix2 W2: ?pmmossmip=<k>[,<bias>] (default 1,0.5; 0 = off = fix1): per-vertex mip-matched coverage threshold (MOSS_MIP):
  // level = k x log2(pixel footprint / texel) + bias (bias ~ the live 3-lookup blend), footprint from the shot camera
  // (max(minor, major / 8): anisotropy 8). ?pmmossshd=<d> (default 0 = off): moss farther than d m from the camera casts
  // shadows (self-occlusion of the far carpet; the near carpet keeps no shadows - g_litter black holes).
  const mmq = (ctx.params.get('pmmossmip') || '').split(',').map(parseFloat);
  const mossMipK = Number.isFinite(mmq[0]) ? Math.max(0, Math.min(2, mmq[0])) : 1, mossMipB = Number.isFinite(mmq[1]) ? Math.max(-2, Math.min(3, mmq[1])) : 0.5;
  // x1 (@128): g_nwBay lawn gap0 p50 def 95.7 -> shd(4 m) 91.6 (RT 78), g_litter near unchanged (no holes), no render-time cost -> default 4 m
  const msd = parseFloat(ctx.params.get('pmmossshd') ?? ''), mossShdD = Number.isFinite(msd) ? Math.max(0, msd) : 4;
  // ?pmmossnrm=<k> (default 2 since x2; 1 = fix1): moss normal-map strength in the tracer (near cushion relief); ?pmmossfar=<k> (default 0 = off):
  // moss beyond ~10-25 m drifts toward a paler grey-olive (the live sheen .32 + clear coat .12 reflect the sky at grazing view:
  // RT pondClient patches 86 vs traced 79; the matte traced moss cannot)
  // x2 (@128): nrm 2 -> d07 near |Lap| 18.8 -> 26.1 (BEFORE 18.4, RT 33.3), g_litter mossNear 16.9 -> 24.8 (RT 27.1): the fibrous relief
  // of the live carpet, matte (no sheen; x2/s_d07.png, s_litter3.png) -> default 2 (1 = fix1)
  // CLEANUP S1 (A2 @128 in-page): nrm 2 -> 1.5 removes the neutral 1-px fireflies in the sunlit g_gardenia moss (mossNear specks 17 -> 3,
  // RT 0, BEFORE 2; frame 262 -> 205) but costs the close relief (g_litter mossNear |Lap| 24.0 -> 19.6, line 18.4 at 512) -> default 1.5
  // plus ?pmmossclose=<d>,<k> (default 1.6,2; 0 = off): moss within d m of the shot camera keeps normal strength k (g_litter / d07 near
  // cushions sit at 0.9-1.4 m, the g_gardenia firefly moss at 1.8-2.4 m). ?pmmossnrm=2&pmmossclose=0 = fix2.
  const mnk = parseFloat(ctx.params.get('pmmossnrm') ?? ''), mossNrmK = Number.isFinite(mnk) ? Math.max(0, Math.min(4, mnk)) : 1.5;
  const mcq = (ctx.params.get('pmmossclose') ?? '').split(',').map(parseFloat);
  const mossCloseD = ctx.params.get('pmmossclose') === '0' ? 0 : Number.isFinite(mcq[0]) ? Math.max(0, Math.min(10, mcq[0])) : 1.6;
  const mossCloseK = Number.isFinite(mcq[1]) ? Math.max(0, Math.min(4, mcq[1])) : 2;
  const mfa = parseFloat(ctx.params.get('pmmossfar') ?? ''), mossFarK = Number.isFinite(mfa) ? Math.max(0, Math.min(1, mfa)) : 0;
  // r7 s2 CLEANUP S1 (verifier: white 1-px fireflies in the sunlit g_gardenia moss 2 -> 25, leaf glint share over stage 1): the specks
  // are NEUTRAL white single px (158,159,148 on (75,81,38) moss) = specular sun / sky hits on the x2 normal-mapped shoots, not the
  // diffuse relief. ?pmmossspec=<k>[,<rmin>] (default 1,0 = fix2): moss specularIntensity x k (after the .2 cap of pmmossmatte) and a
  // per-vertex roughness floor rmin on the moss. ?pmmossfarnrm=<k> (default = pmmossnrm): normal-map strength of the FAR moss variant
  // (beyond ?pmmossshd m), i.e. the x2 relief only where the camera resolves the cushions; ?pmmossfarshd=0: the far variant casts no shadow.
  const msq = (ctx.params.get('pmmossspec') || '').split(',').map(parseFloat);
  const mossSpecK = Number.isFinite(msq[0]) ? Math.max(0, Math.min(1, msq[0])) : 1, mossRMin = Number.isFinite(msq[1]) ? Math.max(0, Math.min(1, msq[1])) : 0;
  const mfn = parseFloat(ctx.params.get('pmmossfarnrm') ?? ''), mossFarNrmK = Number.isFinite(mfn) ? Math.max(0, Math.min(4, mfn)) : (ctx.params.has('pmmossnrm') ? mossNrmK : 2);
  // REVERT PASS (verify4 W2: lawns milkier than BEFORE; moss x1.5 beyond 1.6 m): default far moss (beyond ?pmmossshd = 4 m) back to the
  // fix2 / v3 normal x2; x1.5 stays only in the 1.6-4 m band of the g_gardenia fireflies. ?pmmossfarnrm=1.5 = cleanup.
  const mossFarShadow = ctx.params.get('pmmossfarshd') !== '0';
  // r7 s2 fix1 (verifier W2: near moss blurrier than BEFORE, d07 W2_near |Lap| 18.4 -> 15.9; A/B blur0 restores the fibres): default 0
  const mbk = parseFloat(ctx.params.get('pmmossblur') ?? ''), mossBlurK = Number.isFinite(mbk) ? Math.max(0, Math.min(1, mbk)) : 0;
  const mossInfo = (src, map) => {
    if (!mossV2 || !isMoss(src)) return null;
    const eh = mossHeightTable(map || src.map);
    const mm = mossHit && mossMipK > 0 ? mossMipTable(map || src.map) : null;
    const mp = map || src.map, texel = 0.6 / ((mm?.W || 512) * (mp?.repeat?.x || 1));
    stats.moss = { hit: mossHit, gain: mossGain, fill: mossFillK, blur: mossBlurK, eh: eh ? [0, 16, 32, 48, 64].map((k) => +eh[k].toFixed(3)) : null, mip: mm ? [mossMipK, mossMipB] : 0, shd: mossShdD,
      q: mm ? [1, 2, 3, 4].map((m) => [8, 16, 32].map((k) => +mm.Q[m * MOSS_EH_N + k].toFixed(3))) : null };
    return { eh, gain: mossGain, mip: mm ? { Q: mm.Q, L: mm.L, N: MOSS_EH_N, k: mossMipK, bias: mossMipB, texel } : null, shd: mossFarVar ? mossShdD : 0, far: mossFarK,
      close: mossCloseVar ? mossCloseD : 0, closeIdx: mossCloseVar ? (mossFarVar ? 2 : 1) : 0 };
  };
  // r7 s2 W2 (21:35Z, ground's g_litter note): the live moss carpet casts NO shadow (plants/ground.js prepMesh castShadow: false);
  // the traced moss did (the mesh flag is not carried over): holes in the 1-3 cm shell stack saw almost no sky -> black flecks /
  // holes where RT shows the pale soil, and the lower shells were self-shadowed. ?pmmossshadow=1 = the moss casts shadows again.
  const mossNoShadow = mossV2 && ctx.params.get('pmmossshadow') === '0';   // r7 s3 CLIENT DECISION 2026-11-03: moss casts shadows by default (?pmmossshadow=0 = stage 2)
  const addMossHit = (p) => {
    p.alphaTest = MOSS_AT; if (mossNoShadow) p.castShadow = false; stats.mossHitMats = (stats.mossHitMats || 0) + 1; stats.mossNoShadow = mossNoShadow;
    const b = add(p);
    if (mossFarVar) {   // fix2: variant 1 = far moss, casts shadows; cleanup: own normal strength (?pmmossfarnrm), ?pmmossfarshd=0
      const q = p.clone(); q.alphaTest = MOSS_AT; q.castShadow = mossNoShadow ? mossFarShadow : true;
      if (mossFarNrmK !== mossNrmK && q.normalMap && mossNrmK > 0) q.normalScale.copy(p.normalScale).multiplyScalar(mossFarNrmK / mossNrmK);
      add(q);
    }
    if (mossCloseVar) {   // cleanup S1: variant (far ? 2 : 1) = close moss (within ?pmmossclose m), normal strength mossCloseK
      const q = p.clone(); q.alphaTest = MOSS_AT; q.castShadow = p.castShadow;
      if (q.normalMap) q.normalScale.copy(p.normalScale).multiplyScalar(mossCloseK / mossNrmK);
      add(q); stats.mossClose = [mossCloseD, mossCloseK];
    }
    return b;
  };
  const mossFarVar = mossShdD > 0 && (mossNoShadow || mossFarNrmK !== mossNrmK);
  const mossCloseVar = mossCloseD > 0 && mossNrmK > 0 && Math.abs(mossCloseK - mossNrmK) > 1e-3;
  const mossHitVariants = 1 + (mossFarVar ? 1 : 0) + (mossCloseVar ? 1 : 0);
  const roughMinOf = (src, trans) => {
    if (culmFix && CULM.test(src.name || '')) return 0.5;
    if (leafRMin > 0 && trans < 0 && src.alphaTest > 0 && LEAVES.test(src.name || '')) return leafRMin;
    if ((leafRMin > 0 || mossRMin > 0) && src.alphaTest > 0 && MATTE_CARDS.test(src.name || '')) return Math.max(leafRMin, mossV2 && isMoss(src) ? mossRMin : 0);   // cleanup S1: ?pmmossspec rmin
    if (rockMatte && rockMatte.rmin > 0 && procTri.has(src)) return rockMatte.rmin;   // r7 s2 W8
    if (barkMatte && barkMatte.rmin > 0 && MEAN_CAP.test(src.name || '') && !/background/.test(src.name || '')) return barkMatte.rmin;   // r7 s2 W10
    if (paveRMin > 0 && PAVE_MAT.test(src.name || '') && !PAVE_NOT.test(src.name || '') && !(src.alphaTest > 0)) return paveRMin;   // r7 s2 fix1 W5b
    if (litterRMin > 0 && /^terrain_leaves/.test(src.name || '')) return litterRMin;   // r7 s2 fix2 W5b
    return 0;
  };
  // r7 s2 fix2: per-vertex extras (convert.js) - sky-facing pave top floor, procedural-rock top trim, bark chroma
  const isPave = (src) => PAVE_MAT.test(src.name || '') && !PAVE_NOT.test(src.name || '') && !(src.alphaTest > 0);
  const extrasOf = (src) => ({
    roughMinUp: paveTopRMin > 0 && isPave(src) && /^terrain_step/.test(src.name || '') ? paveTopRMin : 0,   // x1: on every paving the westCourt path got +5 L
    rockTop: rockTopK > 0 && procTri.has(src) ? rockTopK : 0, rockTopN,
    barkChroma: barkChromaK < 1 && MEAN_CAP.test(src.name || '') && !/background/.test(src.name || '') ? barkChromaK : 1,
    pool: poolK > 0 && (src.userData?.stoneUniforms?.uPoolA?.value?.z ?? 0) > 0 ? { A: src.userData.stoneUniforms.uPoolA.value.clone(), k: poolK } : null,
  });
  // r7 s2 CLEANUP S3 (verifier: g_pebbleCourt landing slab 84.4 vs BEFORE 79.3, RT 64.7: RT darkens the settled hollow of the west
  // landing slab per fragment - stone.js uPoolA, court.js COURT.landingPool - into a dark wet pool; the per-vertex capture has none).
  // ?pmpool=<k> (default 0 = fix2): captured tint of stone.js tops x (1 - k x poolA mask) per vertex (the slab top's interior rings);
  // pool A only (the landing; pool B = the client_cam0_14 terrace stays as approved); tint only, no roughness change (no sheen).
  // A2 (@128) pool7: a dark wet hollow where RT has its puddle (slab 84.6 -> 83.5, no sheen; cl/c pebble strip) -> DEFAULT .6 (0 = fix2)
  // r7 s3 deperf d7 (2026-11-05, pinned clock, g_pebbleCourt @128): with the stone refine running (?pmdpstone + ?pmdpcap, refine.js own
  // room) the refined slab captures stone.js's own wet hollow per vertex: an irregular patch with a broken edge where RT has its puddle
  // (pool box mean 65.0 vs RT 64.3, edge |grad L| 5.29 vs 5.32); this ellipse on top turned it into a dark soft disc (k .6: 53.1 / 4.15,
  // k .3: 60.9 / 4.24) -> default k 0 while the stone refine runs, .6 otherwise (the unrefined 1890-vertex slab). ?pmpool=<k> still wins.
  const poolStone = (() => { const sv = PTS.dpParam(ctx.params, 'pmdpstone'), cv = PTS.dpParam(ctx.params, 'pmdpcap'); return !!sv && sv !== '0' && !!cv && cv !== '0' && cv !== 'edge' && ctx.params.get('pmrefpave') !== '0' && !dpStudy; })();
  const pkq = parseFloat(ctx.params.get('pmpool') ?? ''), poolK = Number.isFinite(pkq) ? Math.max(0, Math.min(0.8, pkq)) : poolStone ? 0 : 0.6;
  const roughMinVOf = (src) => (rockMatte && rockMatte.rminV > 0 && Math.abs(rockMatte.rminV - rockMatte.rmin) > 1e-3 && procTri.has(src) ? rockMatte.rminV : 0);
  // glow sheets (see GLOW SHEETS above): on unless ?pmpaperglow=0 / opt.paperGlow = 0
  const paperGlow = opt.paperGlow !== undefined ? !!opt.paperGlow : ctx.params.get('pmpaperglow') !== '0';
  const lampsOn = lampsOnOf(ctx.env);
  // was OPT-IN (?pmdayglow=1) until fix1. It brightens the bedroom / study panes like the live view (p8/cmp_bedroom_14.png), but the glow
  // sheets are metered OFF (session.js / video pt.js) against a live frame whose paper glows, so the film exposure rose
  // +0.2 EV and the 书案 frame lifted again (filmfinal/pt_desk2s_1440: median 109 vs RT 84, p5 32 vs 16)
  // OPT-IN again (?pmdayglow=1) since 2026-10-28: the client rejected the fix-1 look (day glow on + 'soft' portals:
  // flat white panes without their lattice, white sheen on the rack) and chose the pre-fix-1 frame. Fix-1 notes: the lift above was not the glow: the session bloom ran its threshold in
  // gained units (session.js _display, fixed: x 2^(ev + camEV)) and the sheets kept their traced transmission ON TOP of the
  // live glow, which already IS the paper's transmitted daylight (hall_joinery: emissive x glow.y x uHJDay = 'light from
  // behind'): panes 1.16 x RT (fix1c/f2). Day-glow sheets now transmit ?pmdaytrans=<k> (default 0) x their sheet t, like the
  // night glow (t x (1 - lampsOn)): the panes show the live glow, the room gets the window light from the portals + glow.
  const dayGlowOn = opt.dayGlow !== undefined ? !!opt.dayGlow : ctx.params.get('pmdayglow') === '1';
  const dtp = parseFloat(ctx.params.get('pmdaytrans')), dayTransK = Number.isFinite(dtp) ? Math.max(0, Math.min(1, dtp)) : 0;
  const glowMaterials = [];
  // lamp shells by geometry: small meshes (bounding radius < 0.6 m) whose bounds enclose a lit lamp — silk,
  // gauze or canvas bodies and the frames around them. In real time the lamps' shadow maps exclude them; here
  // they must not trap their light either (castShadow = false). Merged furniture meshes are larger and excluded.
  const lampPos = [];
  for (const rec of ctx.lights?.lamps || []) {
    const l = rec.light;
    if (l && l.visible && l.intensity >= 0.01) lampPos.push(l.getWorldPosition(new THREE.Vector3()));
  }
  const shellCache = new Map(), _c = new THREE.Vector3();
  function isShell(mesh) {
    if (!mesh || mesh.isInstancedMesh || !lampPos.length) return false;
    let v = shellCache.get(mesh.uuid);
    if (v !== undefined) return v;
    v = false;
    const g = mesh.geometry;
    if (!g.boundingSphere) g.computeBoundingSphere();
    const r = g.boundingSphere.radius * mesh.matrixWorld.getMaxScaleOnAxis();
    if (r < 0.6) { _c.copy(g.boundingSphere.center).applyMatrix4(mesh.matrixWorld); v = lampPos.some((p) => p.distanceTo(_c) < r); }
    shellCache.set(mesh.uuid, v);
    return v;
  }
  const CLOTH = /canvas|paper|silk|gauze|cloth|fabric|glow/i;
  function translucency(src) {
    const n = src.name || '';
    if (SHEETS[n] !== undefined) return Math.min(0.95, SHEETS[n] * sheetK);
    // r6 (r6_pt_foliage): bamboo leaves are lit almost alike from both sides live; with |t| 0.35 the tracer split them
    // into bright-green and near-black leaves (double-sided normals flipped toward the ray)
    if (src.alphaTest > 0 && /^bambooLea/.test(n)) return -Math.max(leafT, 0.55);
    if (src.alphaTest > 0 && LEAVES.test(n)) return -leafT;
    return 0;
  }
  // library triplanar entries (material name prefix -> textures), resolved LAZILY in classify (r6, CONTRACT 11.9): the old
  // eager mats.textures(n) over every library name baked every not-yet-used library texture set inside createRegistry,
  // a 1.8-2.5 s main-thread task on the first photo (r6_video lk10_hallFront.json; 2.0 s measured here)
  const triLib = new Map();
  const libNames = ctx.mats?.names ? [...ctx.mats.names].sort((a, b) => b.length - a.length) : [];
  function triFor(name) {
    if (!name) return null;
    for (const n of libNames) {
      if (!name.startsWith(n)) continue;
      if (!triLib.has(n)) {
        let t = null;
        try { const tt = ctx.mats.textures(n); if (tt && tt.triplanar && tt.map) t = tt; } catch { t = null; }
        triLib.set(n, t);
      }
      return triLib.get(n) ? [n, triLib.get(n)] : null;     // longest matching library name decides
    }
    return null;
  }
  const emissiveSet = new Set((ctx.lights?.emissives || []).map((e) => e.m));
  const materials = [];
  const cache = new Map();
  // r6: tint factors of albedo-normalising materials (see 'albedo normalisation' above), filled by prepare()
  const normScale = new Map();
  // r6: per-session 1 / E[map] of the mean-map captured materials (see MEAN-MAP CAPTURE), set by convert.js fillBuffers
  let meanScale = null;
  const setMeanScale = (m) => { meanScale = m && m.size ? m : null; };
  const tintScaleOf = (src) => { const a = normScale.get(src) || null, b = meanScale ? meanScale.get(src)?.alb || null : null; return a && b ? [a[0] * b[0], a[1] * b[1], a[2] * b[2]] : a || b; };
  /** async, before slot(): GPU-sample the maps of the albedo-normalising materials among `mats` (convert.js fillBuffers) */
  // r6 (r6_rockery): PROCEDURAL triplanar rocks (material.userData.photoAlbedo: the live shader no longer samples the
  // library triplanar maps). The tracer keeps the library map for its surface detail but NORMALISED to mean 1 (tint
  // x 1 / E[map]), so the captured procedural albedo (wetness included) sets the colour; without a capture the colour is
  // photoAlbedo (x the wet darkening of the fallback path). Their ORM is not read live either: captured roughness only.
  // Before: tint x the pale map (traced 0.42 x live, screen diff at hallFront) and, wherever the capture missed a rock,
  // colour 1 x the pale map = the WHITE 太湖石 / 冠云 of the 路径追踪 film.
  const procTri = new Set();
  async function prepare(mats) {
    const uniq = [...new Set(mats)].filter(Boolean);
    const hinted = uniq.filter((m) => m.map && (m.userData?.irU?.uIrAlb || m.userData?.ihU?.uIhMap));
    const tri = uniq.filter((m) => !m.map && Array.isArray(m.userData?.photoAlbedo) && triFor(m.name));
    await sampleTextures(renderer, hinted.map((m) => m.map).concat(tri.map((m) => triFor(m.name)[1].map)));
    for (const m of hinted) { const s = normalisationScale(m); if (s) normScale.set(m, s); }
    for (const m of tri) {
      const px = TEX_SAMPLES.get(triFor(m.name)[1].map);
      if (!px) continue;
      const E = [0, 0, 0], n = px.length / 4;
      for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) E[k] += Math.max(0, px[i * 4 + k]);
      normScale.set(m, E.map((v) => n / Math.max(1e-3, v)));
      procTri.add(m);
    }
    stats.normalised = normScale.size; stats.procTri = procTri.size;
  }
  const stats = { std: 0, tri: 0, bake: 0, water: 0, wet: 0, shells: 0 };
  let bakeBase = -1;

  function classify(m, mesh) {
    if (m.isShaderMaterial || m.isRawShaderMaterial) {
      if (m.name === 'pond-water-body') return { kind: 'water', needsTangent: true, planarUV: 1 / 2.0 };
      return null;                                   // sky, rain, mist, smoke, reflection overlay ...
    }
    if (!(m.isMeshStandardMaterial || m.isMeshPhysicalMaterial || m.isMeshLambertMaterial || m.isMeshPhongMaterial || m.isMeshBasicMaterial)) return null;
    if (m.name === 'koi') return null;                // vertex-animated (swim paths live in the shader)
    if (!m.map) {
      const tr = triFor(m.name);
      if (tr) return { kind: 'tri', lib: tr[0], tex: tr[1], needsTangent: true };
      const root = rootOfName(mesh);
      if (bake && root === 'terrain' && m.onBeforeCompile !== THREE.Material.prototype.onBeforeCompile && bake.accepts(m)) return { kind: 'bake' };
    }
    return { kind: 'std', needsTangent: !!(m.normalMap || m.clearcoatNormalMap) || (leafNrm && /^tree_leaf/.test(m.name || '') && !!m.userData?.leafUniforms?.uLeafNrm?.value) };   // + parity #10 A
  }
  function rootOfName(o) { let r = o; while (r.parent && r.parent !== ctx.scene) r = r.parent; return r.name; }

  function compiledUniforms(m) {
    try { return renderer.properties.get(m)?.uniforms || null; } catch { return null; }
  }

  // r6 fix 2 (r6_pt_foliage V4: pink-magenta red maple, grey bamboo; ptshader patch 14b). The live leaves tint the light
  // they TRANSMIT with the library sheet-SSS colour (materials/patch_r3.js: irradiance(-N) x albedo x mlSss.rgb x strength;
  // trees.js LEAF_SSS 0xe4f28c, plants/mat.js 0xcef088) and show tinted UNDERSIDES (trees/tree_mats.js: 30 % desaturated
  // x (1.1, 1.05, 0.66) mixed by 3 uUnder, x (1 - 0.6 uUnder); plants x plUnder); the tracer's leaf lobe was neutral, so
  // grey-blue sky light through a red leaf kept its blue (magenta) and bamboo went grey. lobe = the live colour scaled to
  // luminance 1 x the live / traced strength ratio (tree leaves, bamboo; 1 elsewhere) x ?pmleaftk; back = B with
  // desaturation D (tree model: D > 0 also turns on the back-face roughness and gloss floor in the shader); spec = live
  // uSpecOcc x 0.4 for tree leaves. ?pmleaftint=0 = off (A/B), ?pmleafspec=x overrides spec, ?pmleafback=0 no underside tint.
  const leafTintOn = ctx.params.get('pmleaftint') !== '0';
  const leafTK = parseFloat(ctx.params.get('pmleaftk') ?? ''), leafSpecQ = parseFloat(ctx.params.get('pmleafspec') ?? '');
  const leafKP = parseFloat(ctx.params.get('pmleafkp') ?? '');   // A/B: x the plants' strength ratio
  function leafTintsOf(src, trans, mesh) {
    const n = src.name || '', u = compiledUniforms(src) || {}, ud = src.userData || {};
    const tree = /^tree_leaf/.test(n);
    const v3 = (v) => (v && Number.isFinite(v.x) ? [v.x, v.y, v.z] : null);
    let c = v3(u.mlSss?.value);
    if (!c && ud.plSss?.color !== undefined) { const k = new THREE.Color(ud.plSss.color); c = [k.r, k.g, k.b]; }
    if (!c) c = v3(u.plTranslTint?.value) || v3(ud.plUniforms?.plTranslTint?.value);
    if (!c && tree) c = [1.05, 1.12, 0.6];          // tree_mats.js tcol (leaves without the SSS upgrade)
    if (!c) c = [1, 1, 1];
    const L = Math.max(1e-3, 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]);
    // strength: the live transmittance is mlSss.w x mlSssT x L (trees: x transl x atlas mask x crown AO, ~0.64 on average;
    // plants: mlSssT 1), the tracer's |t| is leafT (x transl per vertex for trees) -> about 2x more light through maple /
    // bamboo live. Matched for the two families the verifier measured (tree leaves, bamboo); hue only elsewhere.
    const w = u.mlSss?.value?.w ?? ud.plSss?.strength ?? null;
    let kPar = 1;
    if (Number.isFinite(w) && /^(tree_leaf|bambooLea)/.test(n)) kPar = Math.min(2.5, Math.max(1, w * (tree ? 0.64 : 1) * L / Math.max(0.05, Math.abs(trans))));
    else if (Number.isFinite(w) && plKpCap > 0 && isShadePl(src)) kPar = Math.min(/^banana/.test(n) ? Math.min(plKpCap, plKpBan) : plKpCap, Math.max(1, w * L / Math.max(0.05, Math.abs(trans))));   // r7 s2 W3b (fix1: no pond plants, banana cap)
    if (!tree && Number.isFinite(leafKP)) kPar *= leafKP;
    const k = (Number.isFinite(leafTK) ? leafTK : 1) * kPar;
    const lobe = c.map((x) => Math.max(0, x / L * k));
    let back = [1, 1, 1], D = 0;
    if (tree) {
      // uUnder per species (uTLprm[].y, default 0.16; one material for all species -> the median)
      const lu = u.uTLprm?.value;
      const ys = Array.isArray(lu) ? lu.map((v) => v?.y).filter(Number.isFinite).sort((a, b) => a - b) : [];
      const uu = ys.length ? ys[ys.length >> 1] : 0.16;
      const K = Math.min(0.65, Math.max(0, 3 * uu)), S = 1 - 0.6 * uu;
      back = [1.1, 1.05, 0.66].map((x) => S * ((1 - K) + K * x)); D = 0.3 * K;
      if (ctx.params.get('pmleafback') === '0') { back = [1, 1, 1]; D = 1e-3; }   // A/B: no underside tint (tree model kept)
    } else back = v3(u.plUnder?.value) || v3(ud.plUniforms?.plUnder?.value) || back;
    // gloss: live tree leaves scale the sky specular by uSpecOcc x crown AO^2 (AO >= 0.34, ~0.6 typical -> x 0.4)
    const spec = tree ? (Number.isFinite(leafSpecQ) ? leafSpecQ : (u.uSpecOcc?.value ?? 0.6) * 0.4) : null;
    // plants: specular AND clear coat x mix( 1, AOv^2, plSpecOcc ), AOv = the crown AO baked in the vertex colour (plants/mat.js
    // 'specular self-occlusion'); the tracer had the full sheen on every leaf (pale grey-white bamboo leaves). Mean over the mesh.
    let specK = 1;
    const so = u.plSpecOcc?.value ?? ud.plUniforms?.plSpecOcc?.value;
    const col = mesh?.geometry?.attributes?.color;
    if (!tree && Number.isFinite(so) && so > 0 && col && col.count > 0 && ctx.params.get('pmleafso') !== '0') {
      let a2 = 0, cnt = 0;
      const step = Math.max(1, Math.floor(col.count / 20000));
      for (let i = 0; i < col.count; i += step) {
        const lu = (col.getX(i) + col.getY(i) + col.getZ(i)) / 3, a = Math.min(1, Math.max(0.12, (lu - 0.5) / 0.45));
        a2 += a * a; cnt++;
      }
      specK = 1 + (a2 / cnt - 1) * Math.min(1, so);
    }
    return { lobe, back, D, spec, k, specK };
  }

  function base(src) {
    const p = new THREE.MeshPhysicalMaterial();
    p.name = 'pm:' + (src.name || src.type);
    if (src.color) p.color.copy(src.color);
    p.map = src.map || null;
    // r7 fix1 BARK AO (see aoBaked above)
    const aoB = barkAO && MEAN_CAP.test(src.name || '') && src.map && src.aoMap ? aoBaked(src) : null;
    if (aoB) p.map = aoB.alb;
    // r7 s2 W2: moss atlas with its gap texels filled (mossFilledMap; same size, replaces the map)
    if (mossV2 && (mossFillK > 0 || mossBlurK > 0) && src.map && isMoss(src)) { const f = mossFilledMap(src.map, mossFillK, mossBlurK); if (f) { p.map = f; stats.mossFilled = f.userData.pmFilled; } }
    p.vertexColors = true;
    p.side = THREE.DoubleSide;
    p.opacity = src.opacity ?? 1;
    p.transparent = !!src.transparent && p.opacity < 0.999;
    // bed-curtain / window gauze: the real-time weave patch makes it sheer (alpha), the tracer sees stochastic opacity
    if (/gauze/i.test(src.name || '') && p.opacity < 0.999 && !(src.alphaTest > 0)) { p.transparent = true; p.opacity = Math.max(0.2, p.opacity * 0.6); }
    p.alphaTest = src.alphaTest || 0;
    // r6 fix 1 (r6_pt_foliage V4 (A), NOTES 2026-10-27): ptshader patch 19 (outside-the-walls aerial perspective) skips
    // alpha-class materials only; the background groves' opaque BARK was hazed to the fog colour (pale ghost trunks) while
    // the live trees get no haze. Mark it alpha-class with a threshold its map (alpha 1) never fails.
    if (/^tree_bark_background/.test(src.name || '') && src.map) p.alphaTest = 1e-4;
    p.alphaMap = src.alphaMap || null;
    // (leaf atlases only: the moss map's alpha is a shoot HEIGHT field, not a cut-out)
    if (rimFix && (src.alphaTest || 0) >= 0.1 && src.map && LEAVES.test(src.name || '')) p.userData.pmRim = true;
    if (src.isMeshBasicMaterial) { p.roughness = 1; p.metalness = 0; p.emissive.copy(src.color); p.emissiveIntensity = 1; p.emissiveMap = src.map || null; p.color.setRGB(0, 0, 0); return p; }
    p.normalMap = src.normalMap || null;
    if (src.normalScale) p.normalScale.copy(src.normalScale);
    if (mossNrmK !== 1 && p.normalMap && mossV2 && isMoss(src)) p.normalScale.multiplyScalar(mossNrmK);   // r7 s2 fix2 W2 (?pmmossnrm)
    // alpha-tested cards (leaves, grass, litter) often carry 'volume' normals (spherical / bent, unrelated to the
    // card plane): in a path tracer half of those hits would sample below their own face and die (black crowns).
    // Shade them with the geometric card normal (+ normal map) instead.
    // r7 P6 (moon-gate white bamboo stick): NOT the bamboo culms / branches (opaque culm map that only shares the leaf
    // program's alpha-test config): their smooth cylinder normals are right, flat facets of a 5-7 mm branch put one facet
    // row at the grazing mirror angle to the overcast sky -> a uniform pale stripe along the whole branch.
    if (p.alphaTest > 0 && src.side === THREE.DoubleSide && !(culmFix && CULM.test(src.name || ''))) {
      p.flatShading = true;
      if (smoothLeaf && src.userData?.plUniforms?.plBent?.value === 0) p.userData.pmSmoothCand = true;   // r7 P5b: smooth twin (slot())
      // r7 s2 fix1 W3c (moongate 箬竹 read black): ?pmbentsm=1 = the bent-1 'bambooLeaf' (ruo + far groves) gets the smooth twin too
      // (vertex normals = the live up-bent volume normals, clamped to the 35 deg cone of their face, so none points below it)
      else if (smoothLeaf && bentSmooth && /^bambooLeaf$/.test(src.name || '') && src.userData?.plUniforms?.plBent?.value > 0.5) p.userData.pmSmoothCand = true;
      // r7 s3 parity VEG-17 (?pmbentall=1, DEFAULT OFF): every plBent-1 card family (shrubs, ground tufts, vines, reeds) gets the smooth twin, same cone
      else if (smoothLeaf && ctx.params?.get?.('pmbentall') !== '0' && src.userData?.plUniforms?.plBent?.value > 0.5) { p.userData.pmSmoothCand = true; stats.bentAll = (stats.bentAll || 0) + 1; }
    }
    p.roughness = Math.min(src.roughness ?? 1, 2);
    p.roughnessMap = src.roughnessMap || null;
    // r7 s3 WOOD LOOK: the derived ORM layer replaces the ORM in BOTH variants (same G channel: the study variant is unchanged,
    // no extra texture layer)
    if (woodDerived) { const lib = woodOf(src); const d = lib ? woodBaked(src, lib) : null; if (d) p.roughnessMap = d; }
    // r7 s3 M1 (?pmhgdesat, ptshader 32): ARCHITECTURAL wood (library wood maps, not the ih_* furniture, not bamboo) is eligible for the
    // gated hall lift's desaturation: iridescenceThicknessRange[1] 400 -> 401 (iridescence 0: no effect on the BSDF)
    if (/^wood_(?!bamboo)[a-z]+:orm$/.test(src.roughnessMap?.name || '') && !/^ih_/.test(src.name || '') && !(src.alphaTest > 0)) { p.iridescence = 0; p.iridescenceThicknessRange = [p.iridescenceThicknessRange[0], 401]; }
    if (METAL.test(src.name || '')) { p.metalness = Math.max(0.6, src.metalness ?? 1); p.metalnessMap = null; }
    else { p.metalness = 0; p.metalnessMap = null; }
    // emission (current state: lamps factor, flicker frozen)
    if (src.emissive && (src.emissive.r + src.emissive.g + src.emissive.b) > 0) {
      p.emissive.copy(src.emissive);
      p.emissiveIntensity = src.emissiveIntensity ?? 1;
      p.emissiveMap = src.emissiveMap || (emissiveSet.has(src) ? src.map : null) || null;
    } else p.emissiveIntensity = 0;
    if (src.isMeshPhysicalMaterial) {
      p.clearcoat = src.clearcoat || 0; p.clearcoatRoughness = src.clearcoatRoughness || 0;
      p.clearcoatMap = src.clearcoatMap || null; p.clearcoatRoughnessMap = src.clearcoatRoughnessMap || null;
      p.clearcoatNormalMap = src.clearcoatNormalMap || null; if (src.clearcoatNormalScale) p.clearcoatNormalScale.copy(src.clearcoatNormalScale);
      // r6 (r6_video / r6_pt_foliage: clipped white 'neon' stripe along the near bamboo culm): vegetation clear coats are a
      // rain film the live shader thins by wetness / texture roughness and occludes by sky visibility; the raw factor
      // (culm 0.55 at roughness 0.14) mirrored the sky along every thin cylinder. Alpha-tested plant materials: half the
      // coat, roughness >= 0.3 (CONTRACT 11.6: wet foliage roughness >= 0.35).
      if (src.alphaTest > 0 && p.clearcoat > 0) { p.clearcoat *= 0.5; p.clearcoatRoughness = Math.max(p.clearcoatRoughness, 0.3); }
      // r7 fix1b (r7_s1_pt_surf, verifier P5 / P7: pale lotus tops and lily-pad film at the corridor / pond grazing views): the
      // coat was the sharpest lobe left on the leaves (lotus 0.07 / pads 0.21 at roughness 0.3, x the AO^2 mean only); at
      // 75-80 deg its Fresnel mirrors the overcast sky over whole cupped leaves. Leaves and pads keep only the capped, rough
      // base lobe (specular <= 0.3, roughness >= 0.5). Culms / branches (CULM) keep their thin matte coat (P6).
      if (leafMatte && src.alphaTest > 0 && (LEAVES.test(src.name || '') || /^aquaticFloat$/.test(src.name || '')) && !(culmFix && CULM.test(src.name || ''))) p.clearcoat = 0;
      p.sheen = src.sheen || 0; if (src.sheenColor) p.sheenColor.copy(src.sheenColor); p.sheenRoughness = src.sheenRoughness ?? 1;
      p.sheenColorMap = src.sheenColorMap || null;
      // r6 fix 1 (r6_pt_foliage V4 (D)): the tracer's sheen lobe on alpha-tested plant leaves (lotus 'aquatic' 0.55) gives
      // NaN / huge values at grazing stalks and rims (black / white single-pixel specks) and greys the leaves; live plant
      // sheen is AO^2-occluded. Off for alpha-tested leaf materials.
      if (src.alphaTest > 0 && LEAVES.test(src.name || '')) p.sheen = 0;
      // r7 P7 (d07 pale 'epoxy' moss ground): the moss carpet's sheen 0.32 (live: a soft velvet term) traces as a grey sheen
      // over the whole bed; same rule as the leaves. ?pmmosssheen=1 keeps it.
      if (src.alphaTest > 0 && MATTE_CARDS.test(src.name || '') && ctx.params.get('pmmosssheen') !== '1') p.sheen = 0;
      p.transmission = src.transmission || 0; p.transmissionMap = src.transmissionMap || null;
      p.ior = src.ior ?? 1.5; p.thickness = src.thickness || 0;
      if (src.attenuationColor) p.attenuationColor.copy(src.attenuationColor); p.attenuationDistance = src.attenuationDistance ?? Infinity;
      p.specularIntensity = src.specularIntensity ?? 1; if (src.specularColor) p.specularColor.copy(src.specularColor);
      p.specularIntensityMap = src.specularIntensityMap || null; p.specularColorMap = src.specularColorMap || null;
      p.iridescence = 0;
      // r7 P6: culm / branch rain film: a thin matte coat (<= 0.08 at roughness >= 0.5) and a softer base lobe (specular
      // <= 0.45; the roughness floor 0.5 is applied per vertex, convert.js si.roughMin): no sky mirror band on the culms.
      if (culmFix && CULM.test(src.name || '')) {
        p.clearcoat = Math.min(p.clearcoat, 0.08); p.clearcoatRoughness = Math.max(p.clearcoatRoughness, 0.5);
        p.specularIntensity = Math.min(src.specularIntensity ?? 1, 0.45); p.sheen = 0;
      }
      // r7 fix1 (verifier G1: pale grey 'smear' on the d07 root crease, +0.5 with ?pmleafrmin=0 = a specular term): the moss
      // carpet (specular 0.4 = F90 0.4, rain coat 0.088) mirrors the overcast sky wherever it climbs a steep root flare or
      // bank at a grazing view; live it is AO^2-occluded (plSpecOcc) and SSAO'd. Moss is a fuzz of tiny leaves: matte.
      if (mossMatte && src.alphaTest > 0 && MATTE_CARDS.test(src.name || '')) { p.clearcoat = 0; p.specularIntensity = Math.min(p.specularIntensity, 0.2); }
    }
    if (mossSpecK < 1 && mossV2 && isMoss(src)) { p.specularIntensity *= mossSpecK; stats.mossSpec = [mossSpecK, mossRMin]; }   // r7 s2 cleanup S1 (?pmmossspec)
    if (aoB) p.specularIntensityMap = aoB.spec;   // r7 fix1 BARK AO: crevice specular occlusion (alpha = AO)
    if (paveSpecK < 1 && isPave(src) && (paveSpecAll || /^terrain_step/.test(src.name || ''))) { p.specularIntensity *= paveSpecK; p.clearcoat *= paveSpecK; stats.paveSpec = (stats.paveSpec || 0) + 1; }   // r7 s2 cleanup S3 (?pmpavespec)
    if (barkMatte && MEAN_CAP.test(src.name || '') && !/background/.test(src.name || '')) { p.specularIntensity = Math.min(p.specularIntensity ?? 1, 1) * barkMatte.spec; stats.barkMatte = (stats.barkMatte || 0) + 1; }   // r7 s2 W10
    grimeEncode(p, src);   // r7 s3 M4 (ptshader 35)
    wallEncode(p, src);
    hallEncode(p, src);   // r7 s3 deperf #14 (?pmdphall)
    furnEncode(p, src);   // r7 s3 deperf ?pmfurn (client 11-05)
    leafNrmEncode(p, src);   // r7 s3 parity #10 A (?pmleafnrm)
    return p;
  }

  // 2026-11-10 GROUND V1 (parity J1): while the slot of a source with userData.pmJunction = { cls } is built, every material it adds
  // (variants / clones too) carries the ptshader 42 kind-1 sentinel attenuationDistance = 4096 + 8 + cls; only when groundPtOn().
  let curJn = null, curNJ = false;   // curNJ: a pmNoJunction mesh of a pmJunction source (own ':nj' slot, no sentinel)
  function add(p) { if (curJn !== null && !(p.transmission > 0)) { p.attenuationDistance = 4104 + curJn; stats.junction = (stats.junction || 0) + 1; } materials.push(p); return materials.length - 1; }

  /** returns per-slot info used by convert.js */
  function slot(src, h, mesh, captured = false) {
    const jSrc = groundPtOn() && !!src?.userData?.pmJunction, nj = jSrc && !!mesh?.userData?.pmNoJunction;
    const jn = jSrc && !nj ? Math.max(0, Math.min(7, src.userData.pmJunction.cls | 0)) : null;
    if (jn === null && !nj) return slot0(src, h, mesh, captured);
    const prev = curJn, prevN = curNJ; curJn = jn; curNJ = nj;   // 11-10 parity: loose pieces (pmNoJunction) -> no junction
    try { return slot0(src, h, mesh, captured); } finally { curJn = prev; curNJ = prevN; }
  }
  function slot0(src, h, mesh, captured = false) {
    const shell = h.kind === 'std' && isShell(mesh);
    const key = src.uuid + ':' + h.kind + (captured ? ':c' : '') + (shell ? ':shell' : '') + (curNJ ? ':nj' : '');
    let info = cache.get(key);
    if (info) return info;
    if (h.kind === 'bake') {
      if (bakeBase < 0) {
        bakeBase = materials.length;
        const pudFloorSpec = !!(bake?.opts?.pudFloor ?? bake?.stats?.opts?.pudFloor);   // parity 11-10 hook
        for (const t of bake.tiles) {
          const p = new THREE.MeshPhysicalMaterial({ name: 'pm:terrain_tile', roughness: 1, metalness: 0, side: THREE.DoubleSide, vertexColors: true });
          p.map = t.texAlbedo; p.roughnessMap = t.texOrm; p.normalMap = t.texNormal;
          // 2026-11-10 parity hook (puddle planes): on puddle-floor builds (bake opts.pudFloor) the ORM tile's ALPHA = matint's per-texel floor
          // specular scale (1 open, ~.1 under standing water) -> specularIntensityMap (the same texture object = no extra layer; F0 and F90)
          if (pudFloorSpec) { p.specularIntensityMap = t.texOrm; stats.pudFloorSpec = (stats.pudFloorSpec || 0) + 1; }
          // 2026-11-09 GROUND step 2 (parity NOTES 18:05Z, D3): camera-band tiles with ground INPUT tiles (bake.js, ?pmgroundpt) carry them in
          // the unused sheen slots (sheen 0 = no shading change) + the ptshader 42 sentinel attenuationDistance = 4096 + 8 x kind 0 + cls 0
          // (opaque, white attenuationColor: the library's medium attenuation stays 1). Only when groundPtOn() (the hook is compiled).
          if (t.texGI1 && t.texGI2 && groundPtOn()) { p.sheen = 0; p.sheenColorMap = t.texGI1; p.sheenRoughnessMap = t.texGI2; p.attenuationDistance = 4096 + (t.disp ? (t.disp.cls | 0) : 0); stats.groundIn = (stats.groundIn || 0) + 1; }
          add(p);
        }
        stats.bake = bake.tiles.length;
      }
      info = { base: bakeBase, variants: bake.tiles.length, vertexColors: false, wet: null, emissionMask: null };
    } else if (h.kind === 'water') {
      const p = new THREE.MeshPhysicalMaterial({
        name: 'pm:pond_water', color: new THREE.Color(0.42, 0.50, 0.40), roughness: 0.035, metalness: 0,
        transmission: 0.9, ior: 1.333, thickness: 1.0, attenuationColor: new THREE.Color(0.36, 0.47, 0.33), attenuationDistance: 0.7,
        side: THREE.DoubleSide, vertexColors: true, specularIntensity: 1,
      });
      // drizzle on the pond: sparse rain rings (tileable normal map, 2 m tile on planar UVs, rings <= 16 cm)
      if ((ctx.env.rain ?? 0.55) > 0.02 && ctx.params.get('pmripples') !== '0') {
        p.normalMap = rippleNormalMap();
        const k = 0.08 + 0.22 * Math.min(1, ctx.env.rain ?? 0.55);
        p.normalScale.set(k, k);
      }
      info = { base: add(p), variants: 1, vertexColors: false, wet: null, emissionMask: null };
      stats.water++;
    } else {
      const flags = libFlags(src);
      const p = base(src);
      if (h.kind === 'tri') {
        p.map = h.tex.map; p.normalMap = h.tex.normalMap || null; p.roughnessMap = h.tex.roughnessMap || h.tex.orm || null;
        p.roughness = 1; p.color.set(0xffffff);
        if (procTri.has(src)) { p.roughnessMap = null; p.roughness = Math.min(1, src.userData.avgRoughness ?? src.roughness ?? 0.6); }
        if (procTri.has(src) && rockMatte) {   // r7 s2 W8 (see rockMatte)
          if (rockFade) p.userData.pmRockOrig = { spec: Math.min(p.specularIntensity, 1), ns: p.normalScale.clone() };   // cleanup S2: far variant
          p.specularIntensity = Math.min(p.specularIntensity, 1) * rockMatte.spec;
          if (p.normalMap) p.normalScale.multiplyScalar(rockMatte.nrm);
          stats.rockMatte = (stats.rockMatte || 0) + 1;
        }
        rockReliefEncode(p, src);   // r7 s3 contact #7 (?ctrockpt)
        stats.tri++;
      } else stats.std++;
      // lamp shells: invisible to shadow / diffuse rays so the point light inside reaches the room
      let trans = translucency(src);
      // glow sheet: a translucent sheet whose live shader adds the baked lamp transmission (outside window paper)
      const nightGlow = paperGlow && trans > 0 && lampsOn > 0.002 && isGlowSheet(renderer, mesh, src);
      const dayGlow = !nightGlow && paperGlow && dayGlowOn && trans > 0 && isDayGlowSheet(renderer, mesh, src);
      const glowSheet = nightGlow || dayGlow;
      // captured emission is only kept for genuinely emissive materials (lamp silk, candles, lit windows without a
      // lamp behind them) and glow sheets; other translucent sheets get their light from the lamps instead
      const emissiveCapable = glowSheet || (trans <= 0 && (emissiveSet.has(src) || (src.emissive && src.emissive.r + src.emissive.g + src.emissive.b > 0.05)));
      if (shell || (emissiveCapable && SHELL.test((src.name || '') + ' ' + (mesh.name || '')) && !PAPER.test(src.name || ''))) {
        p.castShadow = false; stats.shells++;
        // a cloth / paper shell without its own glow is lit from inside through the translucency lobe
        if (shell && !emissiveCapable && trans === 0 && CLOTH.test(src.name || '')) trans = -0.6;
      }
      // glow sheet: emission colour scale = live emissive atlas mean / fibre map mean (the atlas is on uv1, which the
      // tracer does not have: the paper's own albedo map (uv0) modulates the glow instead, same mean)
      let glowK = null;
      if (trans > 0) {
        // one paper = two single-sided sheets (outer / inner face): keep the sidedness so a ray that crossed one
        // sheet skips its twin from behind; no baked glow (glow sheets: the live glow, lamp share of t removed)
        p.side = src.side;
        if (glowSheet) {
          const aM = textureMean(src.emissiveMap), mM = src.map ? textureMean(src.map) : null;
          glowK = new THREE.Color(1, 1, 1);
          if (aM) glowK.multiply(aM);
          if (mM && src.map) { glowK.r /= mM.r; glowK.g /= mM.g; glowK.b /= mM.b; }
          p.emissiveMap = mM ? src.map : null;    // fibre map (uv0) modulates the glow; applied below (after E)
          if (nightGlow) trans *= 1 - lampsOn;
          else { trans *= dayTransK; stats.dayGlowSheets = (stats.dayGlowSheets || 0) + 1; }
          glowMaterials.push(p);
          stats.glowSheets = (stats.glowSheets || 0) + 1;
        } else { p.emissiveIntensity = 0; p.emissiveMap = null; p.emissive.setRGB(0, 0, 0); }
        stats.sheets = (stats.sheets || 0) + 1;
      } else if (trans < 0) stats.leaves = (stats.leaves || 0) + 1;
      // r6 (r6_pt_foliage request): true-leaf proxies carry the live per-leaf params (tlD.x indexes uTLprm, x =
      // translucency 0.3 pine .. 1.6 maple): leaf-mode |t| = leafT x that value per vertex (convert.js, attribute tlD)
      let leafPrm = null;
      if (trans < 0) {
        const lu = compiledUniforms(src)?.uTLprm?.value;
        if (Array.isArray(lu) && lu.length) { leafPrm = new Float32Array(lu.length); lu.forEach((v, i) => { leafPrm[i] = Math.min(0.7, Math.max(0.05, leafT * (v?.x ?? 1))); }); }
        // r7 s2 W6 (the willow = the brightest lime in every frame it is in, p50 107 vs RT 85 at client_cam0_14): its whips hang in
        // full sky and are back-lit through both sides; the live willow sits in crown AO / probe shade. The willow's true-leaf
        // param row (trees/species.js willow leaf { transl 1.2, roughness 0.58 }: unique pair) gets ?pmwillowt=<k> (default .6) x
        // its traced translucency; off with ?pmwillowt=1 or ?pmcrownao=0 (W6 off).
        if (leafPrm && willowK !== 1) lu.forEach((v, i) => { if (Math.abs((v?.x ?? 0) - 1.2) < 1e-3 && Math.abs((v?.z ?? 0) - 0.58) < 1e-3) { leafPrm[i] *= willowK; stats.willowRows = (stats.willowRows || 0) + 1; } });
      }
      // r6 fix 2 (r6_pt_foliage V4): leaf tints for ptshader 14b in fields a leaf-mode material does not use (no
      // transmission, no sheen): attenuationColor = transmitted-light colour, sheenColor / sheenRoughness = back-face factor
      if (trans < 0 && leafTintOn && !(p.transmission > 0) && !(p.sheen > 0)) {
        const t = leafTintsOf(src, trans, mesh);
        p.sheen = 0; p.sheenColorMap = null; p.sheenRoughnessMap = null;
        p.attenuationColor.setRGB(t.lobe[0], t.lobe[1], t.lobe[2]); p.attenuationDistance = Infinity;
        p.sheenColor.setRGB(t.back[0], t.back[1], t.back[2]); p.sheenRoughness = 1 - t.D;
        if (t.spec !== null) p.specularIntensity = t.spec;
        // r7 fix1 (P7, verifier: corMaple pale lotus tops at a grazing view over the pond): specularIntensity scales F90 too;
        // live plant leaves 0.38-0.55 reflect up to ~15 % of the overcast sky at 75-80 deg in the tracer's GGX (diffuse ~10 %
        // of it) = pale grey-white leaf tops. Plant leaves (not tree leaves: their 0.24-0.28 is already uSpecOcc x 0.4) <= 0.3.
        else if (leafSpecMax > 0) p.specularIntensity = Math.min(p.specularIntensity, leafSpecMax);
        if (t.specK < 1) { p.specularIntensity *= t.specK; p.clearcoat *= t.specK; }
        stats.leafTints = (stats.leafTints || 0) + 1;
        (stats.leafTintK ||= {})[src.name || '?'] = [+t.k.toFixed(2), t.spec, t.lobe.map((x) => +x.toFixed(2)), +t.specK.toFixed(3)];
      }
      // emission mask: paper / gauze baked lamp transmission (glow attribute) driven by the module's uniforms
      let emissionMask = null;
      if ((trans <= 0 || glowSheet) && (p.emissiveIntensity > 0 || emissiveCapable)) {
        if (mesh.geometry.attributes.glow) {
          const u = compiledUniforms(src);
          const night = u?.uHJNight ? u.uHJNight.value : ctx.env.lamps;
          const day = u?.uHJDay ? u.uHJDay.value : ctx.env.day * 0.5;
          emissionMask = { night, day, constant: 1 };
        } else emissionMask = { constant: 1, night: 1, day: 0 };
      }
      // r6: albedo-normalising patch (see above): without a capture the live albedo is colour x uIrAlb x s (interior_rooms)
      // or colour x s (interior_hall) per map texel
      const ns = normScale.get(src);
      if (ns) {
        const a = src.userData?.irU?.uIrAlb?.value;
        const k = procTri.has(src) ? src.userData.photoAlbedo : (a && a.w !== 0 ? [a.x, a.y, a.z] : [1, 1, 1]);
        p.color.setRGB(p.color.r * ns[0] * k[0], p.color.g * ns[1] * k[1], p.color.b * ns[2] * k[2]);
      }
      if (captured) {
        // per-vertex capture carries tint (x material colour), roughness, metalness and emission strength
        const fallbackTint = [p.color.r, p.color.g, p.color.b];
        const fallbackRough = p.roughness, fallbackMetal = p.metalness;
        const E = p.emissiveIntensity > 0 ? p.emissive.clone() : (src.emissive && src.emissive.r + src.emissive.g + src.emissive.b > 0 ? src.emissive.clone() : new THREE.Color(1, 1, 1));
        const lum = Math.max(1e-4, 0.2126 * E.r + 0.7152 * E.g + 0.0722 * E.b);
        const fallbackEm = p.emissiveIntensity > 0 ? p.emissiveIntensity : 0;
        // metalness: only metals keep the captured factor (x their ORM.b / metalness map); some modules park
        // other data in 'metalness' (or read metal from an ORM map the capture whitened) -> force 0 elsewhere
        const metalOK = METAL.test(src.name || '');
        p.color.set(0xffffff); p.roughness = 1; p.metalness = 1; p.metalnessMap = metalOK ? (src.metalnessMap || src.roughnessMap || null) : null;
        p.emissive.copy(E); p.emissiveIntensity = 1;
        if (!p.emissiveMap && emissiveCapable && src.map && !glowSheet) p.emissiveMap = src.map;
        if (!emissiveCapable) { p.emissive.setRGB(0, 0, 0); p.emissiveIntensity = 0; p.emissiveMap = null; }
        if (glowK) p.emissive.multiply(glowK);    // per-vertex em stays normalised to the live emissive colour E
        const mHit = mossHit && shellOf(src);
        const shellK = !mHit && shellOf(src) ? MOSS_K : 0;
        const rFar = !mHit && !shellK && p.userData.pmRockOrig ? p.userData.pmRockOrig : null;   // cleanup S2 (?pmrockfade)
        const edgePack = !mHit && !shellK && edgeEncode(p, src, trans, emissiveCapable, metalOK);   // r7 s3 deperf #8 (before the variants clone p)
        const addRock = (q0) => { delete q0.userData.pmRockOrig; const b = add(q0); const q = q0.clone(); q.specularIntensity = rFar.spec; q.normalScale.copy(rFar.ns); add(q); stats.rockFade = (stats.rockFade || 0) + 1;
          if (rockNear) { const qn = q0.clone(); qn.normalScale.multiplyScalar(rockNear.k); add(qn); stats.rockNear = [rockNear.k, rockNear.d]; }   // cleanup S2: variant 2 = near
          return b; };
        info = { edgePack, base: mHit ? addMossHit(p) : shellK ? addShells(p) : rFar ? addRock(p) : add(p), variants: mHit ? mossHitVariants : shellK || (rFar ? (rockNear ? 3 : 2) : 1), shellK, rockFade: rFar ? rockFade : null, rockNearD: rFar && rockNear ? rockNear.d : 0, mossHit: mHit, moss: mossInfo(src, p.map), plAO: plAOOf(src), plAOKnee: plAOKneeOf(src), crownAO: crownAOOf(src), vertexColors: false, wet: null, emissionMask: null, captured: true, metalOK, emOK: emissiveCapable, trans, emInvLum: 1 / lum, fallbackTint, fallbackRough, fallbackMetal, fallbackEm: emissiveCapable ? fallbackEm : 0, tintScale: tintScaleOf(src), leafPrm,
          // r6: roughness factors > 1 on an ORM map (library woods 1.12-1.6, interior woods 1.2-1.6: the map's G is dark)
          // reach the capture clamped to 1 (Toksvig / module clamps run on the WHITE map): undone in convert.js when
          // the captured factor sits at the clamp. Screen-space diff at the 书案 pose: traced 0.70-0.89 x live before.
          roughK: meanScale?.has(src) ? meanScale.get(src).roughK : src.roughnessMap && (src.roughness ?? 1) > 1 ? Math.min(src.roughness, 3) : 1,
          roughMean: meanScale?.has(src) ? meanScale.get(src).rough : 1, barkHi: barkMossK > 0 && meanScale?.get(src)?.rHi > 1 ? 1 + (meanScale.get(src).rHi - 1) * barkMossK : 0, roughMin: roughMinOf(src, trans), roughMinV: roughMinVOf(src), ...extrasOf(src) };
        stats.captured = (stats.captured || 0) + 1;
      } else {
        if (glowK) p.emissive.multiply(glowK);
        const variants = [p];
        let wet = null;
        if (flags.W && h.kind !== 'water') {
          // wet look: soaked roughness (library: wetRough ~0.14 stone .. 0.3 porous), darkening ~ porosity
          const u = compiledUniforms(src);
          const mw = u?.mlWet?.value;                        // exposure, porosity, puddle amount, wet roughness
          const por = mw ? mw.y : 0.5, wr = mw ? mw.w : 0.2;
          wet = { darken: Math.min(0.6, 0.92 * por * 0.75), wetRough: wr };
          for (const k of [0.5, 1.0]) {
            const q = p.clone();
            if (p.castShadow === false) q.castShadow = false;
            const target = p.roughnessMap ? wr / 0.75 : wr;
            q.roughness = p.roughness + (Math.min(p.roughness, target) - p.roughness) * k;
            variants.push(q);
          }
          stats.wet++;
        }
        const mHit = !wet && mossHit && shellOf(src);
        const shellK = !wet && !mHit && shellOf(src) ? MOSS_K : 0;
        const b = mHit ? addMossHit(p) : shellK ? addShells(p) : materials.length;
        if (!shellK && !mHit) for (const v of variants) add(v);
        if (glowSheet) for (const v of variants) if (v !== p) glowMaterials.push(v);
        info = { base: b, variants: mHit ? mossHitVariants : shellK || variants.length, shellK, mossHit: mHit, moss: mossInfo(src, p.map), plAO: plAOOf(src), plAOKnee: plAOKneeOf(src), crownAO: crownAOOf(src), vertexColors: !!src.vertexColors, wet, emissionMask, trans, leafPrm, roughMin: roughMinOf(src, trans), roughMinV: roughMinVOf(src), ...extrasOf(src) };
      }
    }
    // r7 s3 deperf ?pmfloorsheen (client 11-05): every variant of the 金砖 slot, after the capture branch set its roughness
    if (floorK > 0 && h.kind !== 'bake' && h.kind !== 'water' && !info.shellK && !info.mossHit) for (let i = 0; i < (info.variants || 1); i++) floorEncode(materials[info.base + i], src);
    // r7 s3 deperf 38 (parity #2): every variant of a wet-top slot
    if (wetCompiled && h.kind !== 'bake' && h.kind !== 'water' && !info.shellK && !info.mossHit) for (let i = 0; i < (info.variants || 1); i++) wetEncode(materials[info.base + i], src);
    // r7 s3 WOOD LOOK: derived variant block (convert.js: + woodOff outside the study)
    if (woodOn && h.kind !== 'bake' && h.kind !== 'water' && !info.shellK && !info.mossHit && !info.rockFade && info.woodOff === undefined) addWoodVariants(src, info);
    // r7 P5b: smooth twins (flatShading off) right after the slot's flat block; convert.js picks smoothAt per mesh
    if (h.kind !== 'bake' && h.kind !== 'water' && info.smoothAt === undefined && materials[info.base]?.userData?.pmSmoothCand) {
      const at = materials.length;
      for (let k = 0; k < info.variants; k++) { const m = materials[info.base + k], q = m.clone(); q.flatShading = false; if (m.castShadow === false) q.castShadow = false; add(q); }
      info.smoothAt = at; info.smoothCos = smoothCos; stats.smoothLeaf = (stats.smoothLeaf || 0) + 1;
    }
    cache.set(key, info);
    return info;
  }

  return { classify, slot, prepare, setMeanScale, materials, stats, glowMaterials, lampsOn };
}
