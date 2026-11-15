// =============================================================================
//  FX: photomode — 「照片」 path-traced photo mode (three-gpu-pathtracer, WebGL2).
// =============================================================================
//  Button 「照片」 in the #bar (or key P): freezes the current camera, lens and time of day, flattens the live
//  scene into one BVH (instancing expanded; every material's real-time shader is captured per vertex, so tints,
//  wetness and variation match; terrain splat captured top-down) and path-traces it progressively:
//    light     sky = the real-time sky shader (importance-sampled env + analytic camera-visible sky), sun / moon
//              as a soft cone light, lamps as small sphere lights with physical 1/r² falloff (their shells stay
//              transparent to shadow rays), the hall's daylight / moonlight portals as one-sided area lights,
//              emissive silk / candles glowing; next-event estimation picks env vs lights by estimated
//              irradiance per shading point.
//    surfaces  window paper is a translucent sheet (daylight into the rooms by day); at dusk / night the hall's
//              outside paper emits the live lamp glow instead (its art-directed look; materials.js GLOW SHEETS),
//              leaves get a back-lit translucency lobe, water = transmissive IOR 1.33.
//    air       analytic height fog identical to the real-time one but only where the sky lights it (rooms and
//              porches stay clear, rain-occlusion map), plus single scattering of lamp light in the mist and
//              drizzle (equi-angular sampling + shadow ray): lantern halos without leaks.
//    lens      the live depth of field of fx 'camera' as a real thin lens (planar focus, 7 blades).
//    display   AOV-guided denoiser (optional), bloom -> core grade -> AgX OutputPass with the live exposure
//              (+ fx 'camera' EV and its film-finish pass when enabled); brightness matched robustly to the
//              real-time frame (weighted percentile of per-cell ratios, sky excluded); with lit paper screens a
//              short metering pass (glow off, ~1 s) sets the exposure first, then the screens glow at that scale.
//              fx 'ssr' / 'temporal' / 'volumetric' are parked while a photo develops (restored on 返回).
//  While a photo develops the real-time renderer is suspended (all other renderer.render calls are dropped),
//  so the GPU is the tracer's; 返回 restores everything exactly. Overlay: progress / samples, 降噪, 保存图片, 返回.
//
//  INERT unless ?fx=photomode / ?fx=all: idle it only adds the button and a key listener; the tracer, the
//  converters and three-gpu-pathtracer itself are dynamically imported on the first 「照片」.
//  Automation: window.__ctx.fx.get('photomode').enter({ targetSamples, denoise }), .stats(), .exit(),
//  .toDataURL(), .setParams({...}), .session; driver script: src/core/fx/photomode/drive.mjs.
//  URL options: pmspp (target samples, 512) pmbounces (7) pmtb (transmissive bounces) pmtex (big texture size,
//  2048) pmleaf (BVH leaf size, 4) pmsun (sun cone angle, deg) pmportals=0 pmfog=0 pmscatter=<k> (lamp halos,
//  0 = off) pmtrans=<leaf>,<paperScale> pmcutoff=1 (keep the lamps' artistic range window) pmdof=0
//  pmfstop=<N>&pmfocus=<m> (manual lens) pmautoex=<0..1> pmexpct=<0..1> pmev=<stops> pmdenoise=0 pmhideui
//  pmdebug=<1..6> (albedo, normal, emission, rough/metal, material id, uv) pmcapture=0 pmpaperglow=0 (traced
//  lamp transmission through the outside paper instead of the live glow) pmmeter=<spp> (metering pass, 8)
//  pmexw=<w> (match weight L^w, 0.5) pmexguard=<EV> (mood guard: median surface at most this much darker than
//  live, 0.6; 99 = off) pmfxoff=0 (keep ssr / temporal / volumetric running while developing).
//  r4 video: enter({ headless: true }) builds the traced scene without the overlay and without suspending the
//  real-time renderer; the 视频 mode (src/core/video/pt.js) then drives the tracer frame by frame itself.
//  r5 vegetation: the trees are traced as the live view shows them from the photo camera (photomode/foliage.js:
//  far card LOD, true leaves shaped near the camera; ?pmfol=0 = raw geometry), then the scene diet keeps the scene
//  inside the measured GPU / browser limits (photomode/diet.js; trees in the garden are never removed; dropped
//  far ground cover is painted into the terrain bake). Vertex attributes are packed (32 B / vertex): up to ~39 M
//  traced vertices (?pmbudgetv=<vertices>, default 36 M; ?pmbudget=<MB>, 4608; ?pmdiet=0). Limits probe:
//  src/core/fx/photomode/limits.html (+ limits.mjs); video check: photomode/videotest.mjs; sheets: photomode/cmp.py.
//  r5 atmosphere: the live weather mist bank / wisps / far-veil haze are rendered from the photo camera and composited
//  over the photo (photomode/haze.js, ?pmhaze=0 off), and camera rays get the walls module's aerial perspective
//  outside the garden walls (ptshader.js 19, ?pmouthaze=0 off): the photo keeps the live view's veiled distance.

export async function create(ctx, api) {
  let session = null, loading = null;

  async function getSession() {
    if (session) return session;
    if (!loading) loading = import('./photomode/session.js').then((m) => (session = new m.PhotoSession(ctx, api)));
    return loading;
  }
  async function enter(opts = {}) {
    const s = await getSession();
    if (!s.active) await s.enter(opts);
  }
  function exit() { session?.exit(); }
  async function toggle() { if (session?.active) exit(); else await enter(); }

  // ---- 「照片」 button (the bar exists in the static page; hidden by CSS in shot mode)
  const bar = document.getElementById('bar');
  let btn = null;
  if (bar) {
    const sep = document.createElement('div'); sep.className = 'sep';
    const seg = document.createElement('div'); seg.className = 'seg';
    btn = document.createElement('button'); btn.className = 'btn'; btn.id = 'bPhoto'; btn.textContent = '照片'; btn.title = '照片：路径追踪出片 (P)';
    btn.onclick = (e) => { e.stopPropagation(); btn.blur(); toggle(); };
    seg.append(btn);
    bar.append(sep, seg);
  }
  // ---- keys (capture phase: while active, photo mode owns the keyboard so the frozen scene stays frozen)
  const onKey = (e) => {
    if (ctx.video?.busy) return;   // r4 video: a film is rendering (it owns the keyboard and, headless, this session)
    const tag = (e.target && e.target.tagName) || '';
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    if (session?.active) { if (session.onKey(e)) { e.stopImmediatePropagation(); e.preventDefault(); } return; }
    if (e.code === 'KeyP' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.repeat) { e.preventDefault(); enter(); }
  };
  addEventListener('keydown', onKey, true);

  return {
    enter, exit, toggle,
    get session() { return session; },
    toDataURL: () => (session ? session.toDataURL() : null),
    setParams: (o) => session?.setParams(o),
    afterFrame() { if (session && session.active && !session.headless) session.frame(); },   // r4 video: a headless session is driven by video/pt.js
    onResize() { session?.onResize(); },
    stats() { return session ? session.stats() : { active: false, phase: 'idle', samples: 0 }; },
  };
}
