// Hardware-adaptive quality tiers (low / medium / high / xhigh) & Auto-Governor DRS 2.0
// v1.1 Zero-Compromise Edition: applies distance-based roof/interior/moss/shader LOD, lean pond reflection,
// RectAreaLight consolidation, and GPU-upload CPU buffer release to low / medium / high, while keeping xhigh 100% untouched.
const LS_Q = 'tingyu.quality.v4';
const LS_Q_LEGACY = 'tingyu.quality.v3';
const LS_DRS = 'tingyu.drs.v3';

export const TIER_ORDER = ['low', 'medium', 'high', 'xhigh'];
export const TIER_LABELS = { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh' };

function normalizeTier(raw) {
  const s = String(raw || '').toLowerCase().trim();
  if (s === 'med') return 'medium';
  if (s === 'ultra') return 'xhigh';
  return TIER_LABELS[s] ? s : '';
}

export function makePresets(dpr) {
  const D = Math.max(1, dpr || 1);
  return {
    low: {
      id: 'low', label: 'low',
      zeroLossOpt: true,
      pr: Math.min(D, 0.75), minPr: 0.55, drs: true,
      post: 'none', // direct renderer with native AA + AgX (1 geometry pass, no planar reflection pass)
      samples: 0, ao: false, aoSamples: 0, pdSamples: 0,
      fx: [],
      shadowSize: 1024, shadowRadius: 2, shadowRefreshEvery: 0,
      maxPointLights: 6, maxShadowLamps: 0, lampShadowSize: 256, maxPortals: 0,
      pondRefl: false, pondReflLean: true, pondReflScale: 0.35, pondReflSamples: 0, pondReflEvery: 5, pondReflStillEvery: 12,
      groundRefl: false, groundReflScale: 0,
      pom: false, pomLayers: 0, detail: false, edge: false, grime: false, wear: false, sss: false, skyVis: false,
      shaderLodDist: 10, aniso: 2,
      roofLodDist: 12, interiorLodDist: 14, mossMaxY: 0, bananaSegs: 16, tasselScale: 0.3,
      rockOctaves: 2, rockLodNear: 6, rockPack: 'lo', ctRock: false, trueLeaves: false,
      geoPack: 'lo', roomDetail: 'min', litterScale: 0.15, plantDensity: 0.15, rainOccRes: 256, plantHmPx: 0.16,
      rainDensity: 0.6,
    },
    medium: {
      id: 'medium', label: 'medium',
      zeroLossOpt: true,
      pr: Math.min(D, 1.0), minPr: 0.65, drs: true,
      post: 'lite', // Half-res bloom + grade + AgX, NO prepass, NO GTAO, NO 4x MSAA float RT
      samples: 0, ao: false, aoSamples: 0, pdSamples: 0,
      fx: [],
      shadowSize: 2048, shadowRadius: 3, shadowRefreshEvery: 0,
      maxPointLights: 10, maxShadowLamps: 0, lampShadowSize: 512, maxPortals: 3,
      pondRefl: true, pondReflLean: true, pondReflScale: 0.5, pondReflSamples: 0, pondReflEvery: 4, pondReflStillEvery: 10,
      groundRefl: false, groundReflScale: 0,
      pom: false, pomLayers: 0, detail: true, edge: false, grime: true, wear: false, sss: true, skyVis: true,
      shaderLodDist: 14, aniso: 4,
      roofLodDist: 16, interiorLodDist: 18, mossMaxY: 4.5, bananaSegs: 22, tasselScale: 0.35,
      rockOctaves: 2, rockLodNear: 10, rockPack: 'lo', ctRock: false, trueLeaves: false,
      geoPack: 'lo', roomDetail: 'lite', litterScale: 0.35, plantDensity: 0.25, rainOccRes: 512, plantHmPx: 0.12,
      rainDensity: 0.82,
    },
    high: {
      id: 'high', label: 'high',
      zeroLossOpt: true,
      pr: Math.min(D, 1.25), minPr: 0.75, drs: false,
      post: 'full', // 2x MSAA + Lite GTAO (8/8) + Bloom + Grade + AgX + camera/volumetric(lite)
      samples: 2, ao: true, aoSamples: 8, pdSamples: 8,
      fx: ['camera', 'volumetric'],
      volSteps: 24, volLampSteps: 8,
      shadowSize: 4096, shadowRadius: 4, shadowRefreshEvery: 8,
      maxPointLights: 16, maxShadowLamps: 1, lampShadowSize: 512, maxPortals: 6,
      pondRefl: true, pondReflLean: true, pondReflScale: 0.65, pondReflSamples: 2, pondReflEvery: 3, pondReflStillEvery: 8,
      groundRefl: true, groundReflScale: 0.35,
      pom: true, pomLayers: 8, detail: true, edge: true, grime: true, wear: true, sss: true, skyVis: true,
      shaderLodDist: 22, aniso: 6,
      roofLodDist: 22, interiorLodDist: 22, mossMaxY: 7.5, bananaSegs: 32, tasselScale: 0.5,
      rockOctaves: 3, rockLodNear: 14, rockPack: 'hi', ctRock: true, trueLeaves: true,
      geoPack: 'hi', roomDetail: 'full', litterScale: 1.0, plantDensity: 1.0, rainOccRes: 1536, plantHmPx: 0.05,
      rainDensity: 0.92,
    },
    xhigh: {
      id: 'xhigh', label: 'xhigh',
      zeroLossOpt: false, // 100% untouched top-tier original full pipeline
      pr: Math.min(D, 1.5), minPr: 0.9, drs: false,
      post: 'full', // Full 5090 real-time pipeline
      samples: 4, ao: true, aoSamples: 24, pdSamples: 16,
      fx: ['gi', 'volumetric', 'ssr', 'temporal', 'camera', 'contact'],
      volSteps: 64, volLampSteps: 16,
      shadowSize: 8192, shadowRadius: 6, shadowRefreshEvery: 2,
      maxPointLights: 26, maxShadowLamps: 4, lampShadowSize: 1024, maxPortals: 99,
      pondRefl: true, pondReflLean: false, pondReflScale: 1.0, pondReflSamples: 4, pondReflEvery: 2, pondReflStillEvery: 2,
      groundRefl: true, groundReflScale: 0.5,
      pom: true, pomLayers: 24, detail: true, edge: true, grime: true, wear: true, sss: true, skyVis: true,
      shaderLodDist: 0, aniso: 8,
      roofLodDist: 0, interiorLodDist: 0, mossMaxY: 999, bananaSegs: 56, tasselScale: 1.0,
      rockOctaves: 4, rockLodNear: 20, rockPack: 'hi', ctRock: true, trueLeaves: true,
      geoPack: 'hi', roomDetail: 'full', litterScale: 1.0, plantDensity: 1.0, rainOccRes: 2048, plantHmPx: 0.05,
      rainDensity: 1.0,
    },
  };
}

export function detectGpuInfo(gl) {
  let gpu = '';
  try {
    const ext = gl?.getExtension('WEBGL_debug_renderer_info');
    gpu = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || '') : String(gl?.getParameter(gl.RENDERER) || '');
  } catch { /* ignore */ }
  let tier = 'medium';
  if (/SwiftShader|llvmpipe|Software|Basic Render|Intel.*(UHD|HD Graphics)|Vega\s*[3-8]\b/i.test(gpu)) {
    tier = 'low';
  } else if (/RTX\s*(4090|5080|5090)/i.test(gpu)) {
    tier = 'xhigh';
  } else if (/RTX\s*(20[78]0|30[6-9]0|40[6-8]0|50[67]0)|RX\s*(6[7-9]00|7[6-9]00|90[7-9]0)|Apple M[2-4]\s*(Pro|Max|Ultra)/i.test(gpu)) {
    tier = 'high';
  } else if (/Radeon|Iris|Arc|GTX|RTX|Apple M|Adreno|Mali/i.test(gpu)) {
    tier = 'medium';
  }
  return { gpu, tier };
}

export function resolveQuality(params, gl) {
  const presets = makePresets(typeof window !== 'undefined' ? window.devicePixelRatio : 1);
  const det = detectGpuInfo(gl);
  const urlQ = normalizeTier(params?.get('q'));
  let savedQ = '';
  try { savedQ = normalizeTier(localStorage.getItem(LS_Q) || localStorage.getItem(LS_Q_LEGACY)); } catch {}
  const tier = presets[urlQ] ? urlQ : presets[savedQ] ? savedQ : det.tier;
  const q = { ...presets[tier], detectedTier: det.tier, gpu: det.gpu };
  try {
    const savedDrs = localStorage.getItem(LS_DRS);
    if (savedDrs === '0' || savedDrs === '1') q.drs = savedDrs === '1';
  } catch {}
  if (params?.has('drs')) q.drs = params.get('drs') !== '0';
  if (params?.has('pr')) { q.pr = Math.max(0.4, Math.min(2.0, parseFloat(params.get('pr')) || q.pr)); q.drs = false; }
  return q;
}

export function switchQualityTier(tier) {
  const norm = normalizeTier(tier);
  if (!norm) return;
  try { localStorage.setItem(LS_Q, norm); } catch {}
  const u = new URL(location.href);
  u.searchParams.set('q', norm);
  location.href = u.toString();
}

export function setDrsPreference(on) {
  try { localStorage.setItem(LS_DRS, on ? '1' : '0'); } catch {}
}

/** Smooth Auto-Governor DRS 2.0: scales pixelRatio and (on zeroLossOpt tiers) distance LOD radius smoothly without reloads. */
export function createDRS(ctx, q) {
  let enabled = !!q.drs;
  let curPr = q.pr;
  let curLod = 1.0;
  let emaMs = 20;
  let cooldown = 2.0;
  ctx.lodScale = 1.0;
  const applyPr = (next) => {
    const clamped = Math.round(Math.max(q.minPr, Math.min(q.pr, next)) * 20) / 20;
    if (Math.abs(clamped - curPr) < 0.04) return;
    curPr = clamped;
    ctx.renderer.setPixelRatio(curPr);
    ctx.renderer.setSize(innerWidth, innerHeight, false);
    ctx.post?.setSize(innerWidth, innerHeight);
    ctx.fx?.onResize(innerWidth * curPr, innerHeight * curPr);
  };
  const applyLod = (next) => {
    if (!q.zeroLossOpt) { curLod = 1.0; ctx.lodScale = 1.0; return; }
    curLod = Math.round(Math.max(0.60, Math.min(1.05, next)) * 20) / 20;
    ctx.lodScale = curLod;
  };
  return {
    get enabled() { return enabled; },
    set enabled(v) {
      enabled = !!v;
      setDrsPreference(enabled);
      if (!enabled) { applyPr(q.pr); applyLod(1.0); }
    },
    get currentPr() { return curPr; },
    get lodScale() { return curLod; },
    update(dt) {
      if (!enabled || ctx.realtime?.suspended || dt <= 0) return;
      emaMs = emaMs * 0.9 + (dt * 1000) * 0.1;
      cooldown -= dt;
      if (cooldown > 0) return;
      if (emaMs > 32) {
        if (curPr > q.minPr) applyPr(curPr - (emaMs > 44 ? 0.15 : 0.1));
        if (q.zeroLossOpt && emaMs > 36 && curLod > 0.60) applyLod(curLod - 0.1);
        cooldown = 1.2;
      } else if (emaMs < 19) {
        if (curPr < q.pr) applyPr(curPr + 0.05);
        if (q.zeroLossOpt && curLod < 1.0) applyLod(curLod + 0.05);
        cooldown = 2.0;
      }
    },
  };
}
