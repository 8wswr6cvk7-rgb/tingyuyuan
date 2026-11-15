// photomode/session.js — one 「照片」 session: freeze -> build the path-traced scene -> progressive render ->
// save / back. The BVH (+ its geometry) is cached between sessions and only rebuilt when the flattened
// positions change (camera-distance LODs / animated flames make that common; the rebuild takes a few seconds).
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { PathTracingRenderer, PhysicalCamera } from 'three-gpu-pathtracer';
import { MeshBVH, CENTER } from 'three-mesh-bvh';
import { buildBVHParallel, createPool } from './bvh.js';
import { patchPathTracingShader, corGradeOn, underOn, pmEnvPackInstall, singleOn } from './ptshader.js';
import { collect, prepareItems, fillBuffers } from './convert.js';
import { captureVertices, halfTable, PM_GPUT, pmGpuT, syncGPU } from './capture.js';
import { createRegistry, isGlowSheet, lampsOnOf } from './materials.js';
import { planBake } from './bake.js';
import { TextureArrays } from './textures.js';
import { renderSky, buildLights, applyRadii } from './envlight.js';
import { Denoiser } from './denoise.js';
import { PhotoUI } from './ui.js';
import { HazeOverlay } from './haze.js';
import { waterOpts, applyPtWater, applyPtPuddles, WaterBypass, findPond, buildPondTwin, windBase, buildKoiTwin } from './water.js';
import { puddleOpts, buildPuddles } from './puddles.js';
import { groundPtPrepare, groundPtOn, groundPtUniforms, groundPtBind, groundGroup } from './groundpt.js';   // r7 s3 GROUND step 2 (?pmgroundpt, DEFAULT OFF)
import { ExposureHalationPass } from '../camera/lens.js';
import { AutoExposure } from '../camera/exposure.js';
import { Blitter } from '../camera/common.js';

const yieldUI = () => new Promise((r) => setTimeout(r, 0));
// r7 s3 parity (planner 11-04, diet fallback): the packed vertex attributes are ONE GL texture (2 RGBA32UI layers, 32 B / vertex);
// one resource <= ~1.25 GB measured on this RTX 5090 (PROGRESS.md LIMITS: 1221 MB ok, 1343 MB fails -> a BLACK trace), so the build
// keeps <= 1.2e9 B = ~37.5 M flattened vertices. ATTR_MARGIN_V = headroom kept when the diet is trimmed for that limit.
const ATTR_MAX_BYTES = 1.2e9, ATTR_MARGIN_V = 3e5;
const attrBytes = (V) => { const W = Math.ceil(Math.sqrt(V)), H = Math.ceil(V / Math.max(1, W)); return W * H * 32; };
const PM_TRACE = typeof location !== 'undefined' && /[?&]pmtrace=1/.test(location.search);   // r6: performance marks 'pm:<step>' (as foliage / diet / capture / bvh)
const pmMark = (k) => { if (PM_TRACE) try { performance.mark('pm:' + k); } catch { /* old browser */ } };
// display source: (radiance - (1 - fogK) x sky-lit mist AOV) x exposure gain (see _matchRatio), then (r5) the live
// rain atmosphere (haze.js: rgb = in-scatter in live HDR units, a = 1 - transmittance) composited x 2^EV
// r7 (P1/P4 sky parity): the camera-visible sky is the live sky shader itself (ptshader pmSky), i.e. already in live
// units, but the exposure match multiplies the whole traced frame by exComp (1.4-1.9 by day, 4 in the study) to bring the
// traced SURFACES to the live brightness -> the sky came out exComp x brighter than live (whiter, flatter, and over the
// bloom threshold). ptshader (pmSkyFog = 1) now also writes the camera-visible sky into the mist AOV (tFog), so the
// line below shows it like the mist: x fogK = 1 / exComp^autoEx = at the live sky radiance (?pmskymatch=0 off).
const SourceShader = {
  uniforms: { tSrc: { value: null }, tFog: { value: null }, uFogK: { value: 1 }, uGain: { value: 1 }, tHaze: { value: null }, uHazeOn: { value: 0 }, uHazeK: { value: 1 } },
  vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 ); }',
  fragmentShader: `uniform sampler2D tSrc, tFog, tHaze; uniform float uGain, uFogK, uHazeOn, uHazeK; varying vec2 vUv;
    void main(){
      vec3 c = max( texture2D( tSrc, vUv ).rgb - ( 1.0 - uFogK ) * texture2D( tFog, vUv ).rgb, 0.0 ) * uGain;
      if ( uHazeOn > 0.5 ) { vec4 h = texture2D( tHaze, vUv ); c = c * clamp( 1.0 - h.a, 0.0, 1.0 ) + max( h.rgb, 0.0 ) * uHazeK; }
      gl_FragColor = vec4( c, 1.0 );
    }`,
};
// 4x4-tap box reduction to a small float target (log-average luminance for the exposure match)
const ReduceShader = new THREE.ShaderMaterial({
  uniforms: { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() } },
  vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4( position.xy, 0.0, 1.0 ); }',
  fragmentShader: `uniform sampler2D tSrc; uniform vec2 uTexel; varying vec2 vUv;
    void main(){ vec3 s = vec3( 0.0 ); for ( int y = 0; y < 4; y ++ ) for ( int x = 0; x < 4; x ++ ) s += texture2D( tSrc, vUv + ( vec2( x, y ) - 1.5 ) * uTexel ).rgb;
      gl_FragColor = vec4( s / 16.0, 1.0 ); }`,
  depthTest: false, depthWrite: false, blending: THREE.NoBlending,
});

function hashPositions(a) {
  let h = 2166136261 >>> 0;
  const u = new Uint32Array(a.buffer, a.byteOffset, a.length);
  for (let i = 0; i < u.length; i += 7) { h ^= u[i]; h = Math.imul(h, 16777619) >>> 0; }
  return h + ':' + a.length;
}

export class PhotoSession {
  constructor(ctx, api) {
    this.ctx = ctx; this.api = api;
    const P = ctx.params;
    this.opt = {
      spp: P.has('pmspp') ? parseInt(P.get('pmspp'), 10) : 512,
      bounces: P.has('pmbounces') ? parseInt(P.get('pmbounces'), 10) : 7,
      tb: P.has('pmtb') ? parseInt(P.get('pmtb'), 10) : 10,
      leaf: P.has('pmleaf') ? parseInt(P.get('pmleaf'), 10) : 4,
      // the engine's daylight / moonlight portals (one-sided RectArea lights in the hall's openings, see
      // core/lights.js) are the lighting design of the interiors: kept as area lights (?pmportals=0: physical
      // transport only — a daylit room is then ~6 EV darker than the live view and needs far more samples)
      portals: P.get('pmportals') !== '0',
      tex: P.has('pmtex') ? parseInt(P.get('pmtex'), 10) : 2048,
      sunAngle: P.has('pmsun') ? parseFloat(P.get('pmsun')) : null,
      ev: P.has('pmev') ? parseFloat(P.get('pmev')) : 0,            // manual exposure offset (stops)
      // match of the real-time frame's brightness: gain = ratio^autoEx (robust ratio, see _matchRatio);
      // 0 = the live camera's exposure exactly
      autoEx: P.has('pmautoex') ? Math.max(0, Math.min(1, parseFloat(P.get('pmautoex')) || 0)) : 1,
      exPct: P.has('pmexpct') ? Math.max(0.02, Math.min(0.98, parseFloat(P.get('pmexpct')) || 0.25)) : 0.25,
      // weight of a grid cell in the match = L_rt^exW (sqrt). Fix round: the lit paper screens no longer need a
      // luminance weighting to count — they are matched by construction (glow sheets, see _frame) and masked out
      // of the statistic; exW = 1 was measured (it raises the gain where the traced bright cells are darker)
      exW: P.has('pmexw') ? Math.max(0, Math.min(2, parseFloat(P.get('pmexw')) || 0)) : 0.5,
      // mood guard (stops): the median surface may not end up more than this much darker than in the live view
      // (comp >= q50 x 2^-G, see _matchRatio); ?pmexguard=99 = plain percentile
      exGuard: P.has('pmexguard') ? Math.max(0, parseFloat(P.get('pmexguard')) || 0) : 0.6,
      // r7 s3 parity 11-09 (planner: METER ROBUSTNESS; d15 wet: hallInterior gain -21 %, pondClient +5 % with the material unchanged):
      // the match keys on the LOW (25 %) quantile of log2(rt / pt), i.e. on the cells where PT is brightest vs RT - PT-only specular that
      // the live frame lacks (wet tops, floor sheen) pulls the gain down once it covers ~10-25 % of the weight. ?pmexrej=<T>[,<cap>]
      // (DEFAULT OFF): OUTLIER-REJECTING quantile - cells more than T stops PT-bright of the weighted median are dropped (lowest first,
      // at most cap of the weight, default .3) before the 25 % quantile; the mood guard keeps the full-set median. No such cells = the
      // same gain by construction. Always logged (alt.r10 / alt.r15 = the T 1 / 1.5 result, no effect); ?pmexdump=1 = per-cell log
      // ratios + weights of the last full match in stats().exposure.dump (CPU replay of any T / cap).
      exRej: (() => { if (!P.has('pmexrej')) return null; const q = String(P.get('pmexrej')).split(',').map(parseFloat); return q[0] > 0 ? { T: Math.min(4, q[0]), cap: Number.isFinite(q[1]) ? Math.max(0, Math.min(0.6, q[1])) : 0.3 } : null; })(),
      exDump: P.get('pmexdump') === '1',
      // r7 s3 parity 11-09 ?pmexfin=1 (DEFAULT OFF, meter stability; see _frame): one more match + display key on the FINISHED image
      exFin: P.get('pmexfin') === '1',
      // r7 s3 parity 11-09 ?pmpondpin=1 (DEFAULT OFF; planner: G2 needs repeatable pond photos): koi + floating leaves of a PHOTO at the
      // pinned uTime as a deterministic function of it (water/koi.js / leaves.js pinned(): re-simulated at a fixed dt from the load state)
      pondPin: P.get('pmpondpin') === '1' || P.get('pmpondpin') === 'film',
      // 11-11 film checkpoint (?pmpondpin=film, tools/film/film.mjs): ALSO in film shots (headless). A film shot freezes koi / leaves at
      // its build; pinned to the engine clock they are in the same place when a crashed shot is rebuilt (no jump at the resume seam)
      pondPinFilm: P.get('pmpondpin') === 'film',
      // outside window paper emits the live lamp glow at dusk / night (materials.js GLOW SHEETS; ?pmpaperglow=0 off)
      paperGlow: P.get('pmpaperglow') !== '0',
      // metering pass when glow sheets are lit: samples traced with the glow OFF before the photo starts (see _frame)
      meterSpp: P.has('pmmeter') ? Math.max(1, parseInt(P.get('pmmeter'), 10) || 8) : 8,
      meterAlways: false, meterFreeze: true,         // testing: meter without glow sheets / keep matching afterwards
      legacyGrade: false,                            // testing: the pre-fix hard-coded copy of fx 'camera' grade softening
      // while a photo develops, fx 'ssr' / 'temporal' / 'volumetric' are switched off (their CPU hooks and any GL
      // work outside renderer.render); ?pmfxoff=0 keeps them running
      fxOff: P.get('pmfxoff') !== '0',
      // r4 video: memory budget of the flattened scene (bytes; ?pmbudget=<MB>) for the scene diet (photomode/diet.js)
      // r5: measured limits (photomode/limits.html, PROGRESS.md): one GL texture <= ~1.25 GB (packed attributes:
      // 32 B / vertex -> ~39 M vertices), one ArrayBuffer < 2 GiB, ~13 GiB of ArrayBuffers per page. Defaults keep a
      // margin: 36 M flattened vertices / 4.5 GB of build buffers; a failed build retries at 60 % (enter()).
      dietBudget: (P.has('pmbudget') ? Math.max(64, parseFloat(P.get('pmbudget')) || 4608) : 4608) * 1048576,
      dietVerts: P.has('pmbudgetv') ? Math.max(1e5, Math.min(38e6, parseFloat(P.get('pmbudgetv')) || 36e6)) : 36e6,   // ?pmbudgetv=<flattened vertices>
      hideUI: P.has('pmhideui'),
      fol: P.get('pmfol') !== '0',                   // r5 foliage proxies (photomode/foliage.js)
      haze: P.get('pmhaze') !== '0',                 // r5 live rain atmosphere over the photo (photomode/haze.js)
      hazeAov: P.get('pmhazeaov') === '1',           // r7 s3 W7 / W8: overlay depth = traced first hit (photomode/haze.js), opt-in
      water: waterOpts(P),                           // r7 s3 W1 / W2 / W3a: traced pond waves, optics, water denoise bypass (photomode/water.js)
      puddle: puddleOpts(P),                         // r7 s3 W5 / W6a: flat puddle mirrors over the live puddle masks (photomode/puddles.js)
      outHaze: P.has('pmouthaze') ? Math.max(0, parseFloat(P.get('pmouthaze')) || 0) : 1,   // r5 aerial perspective outside the walls
      scatter: P.has('pmscatter') ? parseFloat(P.get('pmscatter')) || 0 : 1,               // lamp halos in mist / drizzle
      diet: P.get('pmdiet') !== '0',                 // scene diet (photomode/diet.js)
      // r6 fix1 (I5): bloom threshold / input clamp in LIVE units (x 2^(ev + camEV), see _display). OPT-IN (?pmbloomev=1)
      // since 2026-10-28: where camEV < 0 it LOWERS the threshold, and at the night hall 宫灯 (camEV -0.84 -> threshold x0.56)
      // it adds a large white halo around the lantern (shots/r6/pt_desk/fix1d/bev2/shot1_ab.png); the client's chosen
      // 书案 look (fill lighting) never needed it. Default = pre-r6 units.
      bloomEV: P.get('pmbloomev') === '1',
      // r7 (P1 glare): bloom formulation. 'live' (default) = the live post chain in its own units: the bloom input is the
      // radiance x exComp (scene-linear, BEFORE the camera AE, like core/post.js), live threshold / radius / input clamp
      // (post.bloomClamp) / strength (x bloomK), and a high pass that passes only the energy ABOVE the threshold
      // (bloomSub: L -> max(L - T, 0); the live hard high pass passes the whole texel once L > T, so a sky or paper a few %
      // over the threshold in PT and a few % under it in RT bloomed fully in PT only = the corridor column band / veil);
      // then the camera AE x 2^(ev + camEV) and the live film halation (camera/lens.js ExposureHalationPass) exactly where
      // the live chain applies them (after bloom, before the grade). ?pmbloom=old: the pre-r7 chain (post-gain high pass,
      // threshold x1.15, strength x0.6, no halation; + ?pmbloomev=1 its r6 variant); ?pmbloom=0: no bloom.
      bloom: ({ old: 'old', '0': 'off', off: 'off' })[P.get('pmbloom')] || 'live',
      bloomK: P.has('pmbloomk') ? Math.max(0, parseFloat(P.get('pmbloomk')) || 0) : 1,
      bloomSub: P.get('pmbloomsub') !== '0',
      hal: P.get('pmhal') !== '0',                   // r7 (P4): live film halation in the photo (bloom 'live' only)
      skyMatch: P.get('pmskymatch') !== '0',         // r7: camera-visible sky at the live sky radiance (ptshader pmSkyFog)
      outHazeLive: P.get('pmouthazelive') !== '0',   // r7: outside-the-walls haze with the LIVE walls constants (ptshader 19)
      // r7 (P2): per-sample clamp of the indirect radiance (ptshader 21) at ffK x the display white point of this frame
      // (traced units: AgX white ~3 exposed units / (gain x toneMappingExposure)); ?pmffk=0 off
      ffK: P.has('pmffk') ? Math.max(0, parseFloat(P.get('pmffk')) || 0) : 4,
      // r7 (P3): calibrated lens = the live DOF's CoC limit (camera/dof.js maxCocFull 12 px at 1440 lines) per depth
      // (ptshader 22). OPT-IN: ?pmdofcap=12 = the full live lens (both sides of the focus plane: sharper 书案 back windows =
      // a visible change of the client-approved film), ?pmdofcap=12&pmdofside=near = only the near side (corridor column
      // edge 14 -> 12 px = RT; the white band there was bloom, fixed by the live-unit bloom). Default 0 = round-6 thin lens:
      // the cap's pinhole pre-trace costs ~+40 % film render time (desk 166 -> 238 s) for a 2 px edge change.
      dofCap: P.has('pmdofcap') ? Math.max(0, parseFloat(P.get('pmdofcap')) || 0) : 0,
      dofSide: P.has('pmdofside') ? (({ near: 1, far: 2 })[P.get('pmdofside')] || 0) : (P.has('pmdofcap') ? 0 : 1),
      portalMir: P.get('pmportalmir') !== '0',      // r7 (P1): daylight portals hidden from near-mirror vertices (ptshader 24)
      // r7 fix1 (P4b): KEY PARITY of the 照片 (see _keyMeter): the live camera's own meter reads the traced frame and the photo
      // follows the live frame's key with the live AE compensation (compUp of a deficit / compDown of an excess) x keyK;
      // ?pmkey=0 = off (round-7 v1: PT 3-5 levels under RT on the mean at every photo pose), ?pmkey=<k> scales it. Films keep
      // their exposure plan (video/pt.js; the approved 书案 film is unchanged).
      keyK: P.has('pmkey') ? (P.get('pmkey') === 'ae' || P.get('pmkey') === 'disp' ? 1 : Math.max(0, Math.min(2, parseFloat(P.get('pmkey')) || 0))) : 1,
      // r7 fix1b: which key. 'disp' (default) = DISPLAY key: the photo's display mean follows the live frame as displayed
      // (see _keyDisp); 'ae' (?pmkey=ae) = the fix1 AE-meter key above (v5: hallInterior +5 / westCourt +3 levels OVER RT,
      // overview / hallFront unchanged: a log average is not the displayed brightness)
      keyMode: P.get('pmkey') === 'ae' ? 'ae' : 'disp',
      // r7 fix2 (P1 / P4a / P4c): fill panels that are a diffuse lift in the tracer (ptshader 25): 'cor' (default) = the corridor
      // upward panels | 'all' = + the hall / room fill panels | 'hall' | '0' = old full-BSDF fill lights (lacquer showed their
      // specular image). 'all' takes the milky film off the hallInterior side tables (pale glint 6789 -> 3553, RT 1861) but moves
      // the client-approved 书案 film (mean |d| 1.2 -> 8.8 vs pt_desk_f015: warmer, more saturated wood, -6.5 levels): the room
      // fills stay full lights until the client decides (fix2/sheets/desk_full.png).
      fillDiff: ['0', 'all', 'hall'].includes(P.get('pmfilldiff')) ? P.get('pmfilldiff') : 'cor',
      // r7 fix2: the corridor lift only at covered points (ptshader 25 tag 2; ?pmfillcover=0 = also on the garden outside)
      fillCover: P.get('pmfillcover') !== '0',
      // r7 fix2 (P4b films): FILM display key (see _filmKeyCheck): the shot's first film frame follows the live frame of the
      // same step as displayed, raise-only, constant for the shot. ?pmfilmkey=0 = old (keyEV 0 in films)
      filmKey: P.get('pmfilmkey') !== '0',
      // r7 s2 (W1, client decision): GRADED NEUTRAL corridor fill (envlight.js buildLights + ptshader 26). ?pmcorgrade=0 = stage-1
      // (flat 0.2 side-sky lift); ?pmcorfill=<K> deep level by day (default 1.3; the eave edge / night keep the stage-1 0.2),
      // ?pmcordesat=<s> desaturated diffuse response of the fill (default 0.75; 0 = the physical chestnut), ?pmcorsheet=<k> cap of
      // the lantern paper's fill response (default 0.2 = stage-1 level), ?pmcorlook=<m> normal look-ahead of the grade (0.35)
      corGrade: corGradeOn(P),
      corK: P.has('pmcorfill') ? Math.max(0, parseFloat(P.get('pmcorfill')) || 0) : null,
      corDesat: P.has('pmcordesat') ? Math.max(0, Math.min(1, parseFloat(P.get('pmcordesat')) || 0)) : 0.82,   // fix1: .75 -> .82 (corClip eave r/g 1.31 -> 1.25-1.29, client 1.30 = RT)
      corSheet: P.has('pmcorsheet') ? Math.max(0, parseFloat(P.get('pmcorsheet')) || 0) : 0.2,
      corLook: P.has('pmcorlook') ? Math.max(0, Math.min(1, parseFloat(P.get('pmcorlook')) || 0)) : 0.35,
      // ?pmcorycap=<Y>: the fill's response of a bright OPAQUE surface is capped at that of albedo luminance Y (the pale 望砖 strips
      // between the rafters, plaster, stone bases turned into white lines under a lift sized for 0.02-0.04 lacquer); 0 = off
      corYcap: P.has('pmcorycap') ? Math.max(0, parseFloat(P.get('pmcorycap')) || 0) : 0.04,
      // r7 s2 fix1 (W1): ?pmcordown=<kd> cut of the fill on horizontal UNDERSIDES in the panels' near field (beam / 枋 / 挂落 bottoms
      // 0.6-1.2 m over the panel: the pale stripe under the bend beam; the ceiling >= 1.4 m over the panel keeps it), 0 = off;
      // ?pmcorfloor=0|1 PALE FLOOR: opaque surfaces of albedo luminance > .25-.45 get exactly the stage-1 response (the day-time lantern
      // silk fell below stage-1 under the cap: dull grey)
      corKd: P.has('pmcordown') ? Math.max(0, Math.min(0.95, parseFloat(P.get('pmcordown')) || 0)) : 0.9,   // fix1 resume ab4: .75 -> .9 (bend-beam chamfer / underside 24.6 -> 21.1, eave pale 1348 -> 848)
      // ?pmcorceil=<k>: ceiling boost of the fill on the rafters / boards above the beams (fix1, + k x day)
      corCeil: P.has('pmcorceil') ? Math.max(0, Math.min(2, parseFloat(P.get('pmcorceil')) || 0)) : 0.4,   // fix1 resume ab4: .25 -> .4 (keeps the ceiling at 22.3 with kd .9)
      corFloor: P.has('pmcorfloor') ? Math.max(0, Math.min(1, parseFloat(P.get('pmcorfloor')) || 0)) : 1,
      // r7 s2 (W3d, OPT-IN, client choice): crown interior lift = per-leaf transmittance of sky-light shadow rays leaving a tree leaf
      // (ptshader 27, compiled in only with ?pmcrownlift=<k> > 0; default 0 = off)
      crownLift: P.has('pmcrownlift') ? Math.max(0, Math.min(1, parseFloat(P.get('pmcrownlift')) || 0)) : 0.8,   // r7 s3 CLIENT DECISION 2026-11-03: default ON .8 (?pmcrownlift=0 = stage 2)
      // r7 s2 fix1 (W3d v2, same opt-in): ?pmcrownsun=<k> sun transmittance per leaf (0 = sun blocked as before), ?pmcrownd=<m> crown
      // depth (leaf crossings farther than D from the point block: the crown-level shading stays), ?pmcrownb=<b> scale of the
      // transmitted samples (ptshader 27 / pmCrown)
      crownSun: P.has('pmcrownsun') ? Math.max(0, Math.min(1, parseFloat(P.get('pmcrownsun')) || 0)) : 0,   // fix1 ab1 / ab3: the sun option added nothing at the core (was .35)
      // fix1 resume: ?pmcrownal=lo,hi leaf-colour gate (ptshader 27 (6): weight x (1 - smoothstep(lo, hi, luma / max of the leaf albedo)),
      // red / orange crowns get the lift, green ones do not); ?pmcrownal=0 = off
      crownA: (() => { const v = P.get('pmcrownal'); if (v === '0') return [0.45, 0.62, 0]; const a = (v || '').split(',').map(parseFloat); return [Number.isFinite(a[0]) ? a[0] : 0.45, Number.isFinite(a[1]) ? a[1] : 0.62, 1]; })(),
      crownD: P.has('pmcrownd') ? Math.max(0.1, parseFloat(P.get('pmcrownd')) || 1.5) : 1.5,
      crownB: P.has('pmcrownb') ? Math.max(0, Math.min(4, parseFloat(P.get('pmcrownb')) || 0)) : 1,
      // ?pmcrownw=lo,hi,w0: depth weight 1 - smoothstep(lo, hi, live crown AO per vertex) (convert.js: 2 + AO in the emission-mask channel
      // of non-emissive tree leaves); w0 = the weight where that channel is absent
      crownW: (() => { const a = (P.get('pmcrownw') || '').split(',').map(parseFloat); return [Number.isFinite(a[0]) ? a[0] : 0.45, Number.isFinite(a[1]) ? a[1] : 0.85, Number.isFinite(a[2]) ? a[2] : 1, Number.isFinite(a[3]) ? a[3] : 4]; })(),   // 4th: species exponent p (crossed leaf passes k x (t / t_maple)^p)
      // r7 s2 fix1 (W1 / L-key-1): ?pmkeymask=cor = the display key measured on the pixels OUTSIDE the corridor volume (first-hit
      // distance AOV -> world; only when the camera stands inside the corridor: every other pose is bit-identical); 0 = off
      // r7 s2 cleanup (L1 / W3, ptshader 31): UNDERSTOREY TRANSPORT. ?pmunderlift=<k>: env-NEE shadow rays from understorey receivers
      // (ground, culms, bamboo / shrub / grass leaves) pass crossed bamboo / shrub / banana leaves with transmittance k each (0 = off);
      // ?pmunderw=g,c,l receiver weights (ground, culm / stem, plant leaves); ?pmundersun=<k> the sun too (0 = blocked as before);
      // ?pmundertree=1 tree leaves crossable too; ?pmundercut=<T> transmittance below which the leaf blocks
      underLift: P.has('pmunderlift') ? Math.max(0, Math.min(1, parseFloat(P.get('pmunderlift')) || 0)) : 0.7,   // r7 s3 CLIENT DECISION 2026-11-03: default ON .7 (?pmunderlift=0 = stage 2)
      underW: (() => { const a = (P.get('pmunderw') || '').split(',').map(parseFloat); return [Number.isFinite(a[0]) ? a[0] : 1, Number.isFinite(a[1]) ? a[1] : 1, Number.isFinite(a[2]) ? a[2] : 1]; })(),
      underSun: P.has('pmundersun') ? Math.max(0, Math.min(1, parseFloat(P.get('pmundersun')) || 0)) : 0,
      underTree: P.get('pmundertree') === '1' ? 1 : 0,
      underCut: P.has('pmundercut') ? Math.max(1e-4, Math.min(0.9, parseFloat(P.get('pmundercut')) || 0.02)) : 0.02,
      keyMask: P.has('pmkeymask') ? P.get('pmkeymask') === 'cor' || P.get('pmkeymask') === '1' : false,
      // r7 s2 (W12, OPT-IN, client choice): overcast sun split (envlight.js sunLobe): ?pmsunsplit=<f> moves f x day of the sun into a
      // circumsolar lobe of the lighting env (?pmsunsplit=live: f = 1 - the live shadow.intensity, 0.32 at 14 h).
      // DEFAULT 0.9 since 2026-11-09 03:43Z (client 11-07 '按照你的建议来', t9 sheet review/client/client_sunsplit.jpg: rain-sun glints 6564 -> 0,
      // desk film 1.86 <= 2); ?pmsunsplit=0 = off (the earlier default)
      // r7 s2 (L-key-1, A/B only): display-key statistic 'mean' (default) | 'median' (?pmkeystat=median)
      keyStat: P.get('pmkeystat') === 'median' ? 'median' : 'mean',
      // r7 s2 (L-wall-1, OPT-IN only): warm anti-solar side sky in the lighting env (envlight.js envWarm), ?pmenvwarm=<k>; default 0
      envWarm: P.has('pmenvwarm') ? Math.max(0, Math.min(3, parseFloat(P.get('pmenvwarm')) || 0)) : 0,
      sunSplit: P.has('pmsunsplit') ? (P.get('pmsunsplit') === 'live' ? -1 : Math.max(0, Math.min(0.9, parseFloat(P.get('pmsunsplit')) || 0))) : 0.9,
    };
    this.opt.tb = Math.max(this.opt.tb, 14 - this.opt.bounces);     // stratified dims 17 / 18 (see setParams)
    this._optDefaults = { ...this.opt };
    this.active = false; this.phase = 'idle'; this.error = null;
    this.samples = 0; this.denoise = P.get('pmdenoise') !== '0';
    this.cache = { bvh: null, bvhGeom: null, hash: null };
    this.timings = {};
    this.tilesPerFrame = 2; this._lastT = 0;
    this.exComp = 1; this._exAt = 0; this.refLum = 0; this.camEV = 0; this.fogK = 1;
    this.keyEV = 0; this._keyDue = false; this.camMeas = NaN; this._keyInfo = null;
    this.ui = new PhotoUI({ onSave: () => this.save(), onBack: () => this.exit(), onDenoise: () => this.toggleDenoise() });
    this.ui.setDenoise(this.denoise);
    this._idleTimer = 0;
  }

  // ------------------------------------------------------------------------------------------ public
  async enter(o = {}) {
    if (this.active) return;
    clearTimeout(this._idleTimer);
    const { ctx } = this;
    this.active = true; this.phase = 'build'; this.error = null; this.samples = 0; this._glChecked = false; this._hazeM = null;
    if (this._glFence) { try { this.ctx.renderer.getContext().deleteSync(this._glFence); } catch { /* lost */ } this._glFence = null; }
    if (this.haze) this.haze.key = '';     // the weather state (time of day, rain) may differ from the last photo's
    this.headless = !!o.headless;   // r4 video: no overlay, no real-time suspension; video/pt.js drives the tracer
    // r7 s3 parity 11-09 ?pmpondpin=1: the LIVE koi + floating leaves are set to their state at the pinned uTime (deterministic,
    // water/koi.js / leaves.js pinned()) for the whole photo - RT reference grid, live display key and traced capture alike; exit()
    // restores them (the live swim / drift continue from their own state). Photos only.
    this._pondUnpin?.(); this._pondUnpin = null; this.pondPinStats = null;
    if (this.opt.pondPin && (!this.headless || this.opt.pondPinFilm)) { try { this._pondUnpin = this._pondPin(); } catch (e) { console.warn('[photomode] pond pin', e); } }
    this.dietCams = Array.isArray(o.dietCams) ? o.dietCams : null;   // r4 video: the shot's camera poses for the scene diet
    if (o.denoise !== undefined) { this.denoise = !!o.denoise; this.ui.setDenoise(this.denoise); }
    if (o.targetSamples) this.opt.spp = o.targetSamples;
    if (o.bounces) this.opt.bounces = o.bounces;
    // enter({ opt }): session options for THIS photo (in-page A/B); options it leaves out fall back to the URL defaults
    if (o.opt && typeof o.opt === 'object') for (const k of ['exW', 'exPct', 'exGuard', 'paperGlow', 'fxOff', 'autoEx', 'ev', 'meterSpp', 'meterAlways', 'meterFreeze', 'legacyGrade', 'fol', 'diet', 'dietVerts', 'dietBudget', 'haze', 'outHaze', 'scatter', 'bloom', 'bloomK', 'bloomSub', 'hal', 'ffK', 'dofCap', 'dofSide', 'portalMir', 'skyMatch', 'outHazeLive', 'keyK', 'keyMode', 'corGrade', 'corK', 'corDesat', 'corSheet', 'corLook', 'crownLift', 'sunSplit', 'keyStat', 'envWarm', 'corH', 'corYcap', 'corKd', 'corFloor', 'corCeil', 'keyMask', 'crownSun', 'crownD', 'crownB', 'crownW', 'crownA', 'underLift', 'underW', 'underSun', 'underTree', 'underCut']) this.opt[k] = o.opt[k] !== undefined ? o.opt[k] : this._optDefaults[k];
    // r7 s3 parity (planner 11-04): this photo's EFFECTIVE diet budget, reset for every photo. The old retry shrank this.opt.dietVerts /
    // dietBudget in place, so one failed build kept the whole rest of the page at 60 % (contact c1 / c2 from the ~6th build on)
    this._effV = this.opt.dietVerts; this._effB = this.opt.dietBudget; this._fallback = 0; this._fallbackWhy = null; this._forceDiet = false; this._trim = null; this._growthV = null;
    this.t0 = performance.now(); this.timings = {};
    // freeze: camera snapshot (fresh projection: no TAA jitter / view offsets), time of day, input
    const c = ctx.camera;
    c.updateMatrixWorld();
    const size = ctx.renderer.getDrawingBufferSize(new THREE.Vector2());
    this.size = size;
    const cam = new PhysicalCamera(c.fov, size.x / size.y, c.near, c.far);
    c.getWorldPosition(cam.position); c.getWorldQuaternion(cam.quaternion); cam.zoom = c.zoom || 1;
    cam.updateMatrixWorld(true); cam.updateProjectionMatrix();
    this.cam = cam;
    this._setLens(cam);
    this._savedTransition = ctx.env.transition; ctx.env.transition = null;
    if (this.opt.hideUI) document.body.classList.add('pmHide');
    if (!this.headless) { this.ui.show(); this.ui.shutter(); this.ui.setDenoise(this.denoise); }
    this.ui.status('整理场景…', 0.02);
    // glow sheets (materials.js): the outside window paper emits the live lamp glow at dusk / night
    this._glowMeshes = []; this._glowIdx = []; this._glowK = null; this.glowMask = null; this._meter = null; this._exHist = [];
    if (this.opt.paperGlow && lampsOnOf(ctx.env) > 0.002) {
      ctx.scene.traverseVisible((o) => { if (o.isMesh && !Array.isArray(o.material) && isGlowSheet(ctx.renderer, o, o.material)) this._glowMeshes.push(o); });
    }
    // brightness reference: the real-time frame (linear HDR, before post) from the frozen camera
    try { this.refGrid = this._referenceGrid(); this.refLum = this.refGrid.reduce((x, y) => x + y, 0) / this.refGrid.length; } catch (e) { console.warn('[photomode] reference', e); this.refGrid = null; this.refLum = 0; }
    this.exComp = 1; this._exAt = 0; this.fogK = 1;
    // live auto-exposure offset of fx 'camera' (EV on top of the base exposure): frozen with the frame
    const camFX = ctx.fx?.get?.('camera');
    this.camEV = 0; this.camMeas = NaN; this.keyEV = 0; this._keyDue = false; this._keyAt = 0; this._keyInfo = null;
    try { if (camFX && !camFX.stats?.().bypass && camFX.cfg?.ae !== false) this.camEV = this._readCamEV(camFX); } catch { this.camEV = 0; }
    // r7 fix1b: the live frame AS DISPLAYED = the display key's target (now if the canvas is preserved, else the next live frame)
    this._liveDisp = null;
    if (this.opt.keyK > 0 && this.opt.keyMode === 'disp' && !this.headless) { try { this._armLiveDisp(); } catch (e) { console.warn('[photomode] live display', e); } }
    // r7 fix2 (P4b films): headless = a 视频 shot: the next live frame (job.js steps the engine to frame 0's mid-shutter, which
    // renders it on the canvas before the traced frame replaces it) is the film key's target (_filmKeyCheck)
    this._filmKey = null; this._filmKeyInfo = null;
    if (this.headless && this.opt.filmKey && this.opt.keyK > 0 && this.opt.keyMode === 'disp') { try { this._filmKey = 'arm'; this._armLiveDisp(); } catch (e) { this._filmKey = null; console.warn('[photomode] film live display', e); } }
    try {
      // r5 graceful fallback, r7 s3 parity (planner 11-04):
      //   (1) over the GL attribute limit (checked in _prepare BEFORE the capture): rebuild with the diet short by this camera's
      //       measured post-diet growth (+ ATTR_MARGIN_V); the diet's own order drops the least visible units first (far /
      //       off-screen / sub-pixel), near geometry stays (up to twice);
      //   (2) any other allocation failure (one ArrayBuffer < 2 GiB, ~13 GiB of ArrayBuffers per page): retry at 60 % of the
      //       budget (twice at most), for THIS photo only - the next photo starts at the full budget again (_effV / _effB).
      // Both are logged: [photomode] console warning, stats().scene.budget { trim, fallback, why }, status line.
      let trims = 0, falls = 0;
      for (;;) {
        try { await this._prepare(); break; } catch (e) {
          const msg = String((e && e.message) || e);
          if (e?.pmAttrCap && trims < 2 && this.active) {
            trims++; this._forceDiet = true; this._trim = { ...e.pmAttrCap, n: trims };
            console.warn(`[photomode] ${msg}: rebuilding with ${((e.pmAttrCap.growth ?? 0) / 1e6).toFixed(2)} M vertices kept free for the geometry added after the diet (least visible units dropped first)`);
            this.ui.status('场景超出 GL 纹理上限：精简远处 / 画外几何后重试…', 0.04);
            await yieldUI();
            continue;
          }
          if (falls < 2 && this.active && /allocation|too large|out of memory|invalid typed array|invalid array buffer/i.test(msg)) {
            falls++; this._fallback = falls; this._fallbackWhy = msg.slice(0, 200); this._forceDiet = true;
            this._effV = Math.round(this._effV * 0.6); this._effB = Math.round(this._effB * 0.6);
            console.warn(`[photomode] build failed (${msg}): retrying THIS photo with ${(this._effV / 1e6).toFixed(1)} M vertices / ${Math.round(this._effB / 1048576)} MB`);
            this.ui.status('场景过大，本张缩减后重试…', 0.04);
            await yieldUI();
            continue;
          }
          throw e;
        }
      }
      if (!this.active) return;
      this.phase = 'render';
      if (!this.headless) this._suspend();
      this.tStart = performance.now();
      this.timings.ready = Math.round(this.tStart - this.t0);
      this.ui.setReady(true);
    } catch (e) {
      console.error('[photomode] build failed', e);
      this.error = String(e && e.message || e);
      this.phase = 'error';
      this.ui.status('失败：' + this.error, 0);
    }
  }

  exit() {
    if (!this.active) return;
    this.active = false; this.phase = 'idle'; this.headless = false;
    this._pondUnpin?.(); this._pondUnpin = null;   // ?pmpondpin: the live pond back to its own state
    this._resume();
    if (this._pool) { for (const w of this._pool) w.terminate(); this._pool = null; }
    if (this._savedTransition && !this.ctx.env.transition) this.ctx.env.transition = this._savedTransition;
    this._savedTransition = null;
    this.ui.hide();
    document.body.classList.remove('pmHide');
    // free the big GPU buffers if photo mode is not re-entered soon (BVH stays cached on the CPU)
    clearTimeout(this._idleTimer);
    this._idleTimer = setTimeout(() => { if (!this.active) this._releaseGPU(); }, 90000);
  }

  onKey(e) {
    if (this.headless) return false;   // r4 video
    const k = e.code;
    if (k === 'Escape' || k === 'KeyP') { this.exit(); return true; }
    if (k === 'KeyS' && this._photoReady()) { this.save(); return true; }
    if (k === 'KeyD' && this.phase === 'render') { this.toggleDenoise(); return true; }
    return true;   // swallow everything else (N / V / WASD would change the frozen scene)
  }

  /**
   * Lens: the live depth of field of fx 'camera' (first person: T1.8 autofocus; orbit: the gentle 'miniature'
   * lens) as a real thin lens — same aperture x amount and focus distance, 7 blades. Without it (or ?pmdof=0)
   * the aperture is ~0 (the DOF code path stays compiled in: no shader variant switch between sessions).
   * ?pmfstop=N&pmfocus=m: manual lens (f-number on this camera's focal length).
   */
  _setLens(cam) {
    const { ctx } = this, P = ctx.params;
    let A = 0, F = 25;
    const camFX = ctx.fx?.get?.('camera');
    try {
      if (camFX && P.get('pmdof') !== '0') {
        const st = camFX.stats();
        if (!st.bypass && camFX.cfg?.dof !== false) { A = (st.aperture || 0) * Math.min(1, st.dof || 0); F = st.focus > 0.05 ? st.focus : (st.focusTarget > 0.05 ? st.focusTarget : 25); }
      }
    } catch { A = 0; }
    if (P.has('pmfocus')) F = Math.max(0.1, parseFloat(P.get('pmfocus')) || F);
    cam.focusDistance = F;
    cam.apertureBlades = 7; cam.apertureRotation = 0.35;
    if (P.has('pmfstop')) cam.fStop = Math.max(0.5, parseFloat(P.get('pmfstop')) || 8);
    else cam.bokehSize = Math.max(A * 1000, 1e-4);        // mm in the tracer's units = aperture diameter in m x 1000
    this.lens = { aperture: +(cam.bokehSize / 1000).toFixed(4), focus: +F.toFixed(2), fStop: +cam.fStop.toFixed(2), cap: this.opt.dofCap, side: this.opt.dofSide };
    const mat = this.pt?.material, u = mat?.uniforms;
    if (u?.pmDofCap) {
      u.pmDofCap.value = this.opt.dofCap;
      if (u.pmDofSide) u.pmDofSide.value = this.opt.dofSide;
      if (u.pmPortalMir) u.pmPortalMir.value.set(0.06, this.opt.portalMir ? 0.12 : 0);
      // the cap's pinhole traversal is a shader variant (ptshader 22): compiled in only while a cap is asked for
      if (this.opt.dofCap > 0 && !mat.defines.PM_DOFCAP) { mat.defines.PM_DOFCAP = 1; mat.needsUpdate = true; }
    }
    this._updateFF();
  }

  /** r7 (P2): firefly clamp of the indirect radiance = ffK x the display white point in traced units (AgX white ~3) */
  _updateFF() {
    const u = this.pt?.material?.uniforms;
    if (!u?.pmFFClamp) return;
    const g = this._gain() * Math.max(1e-4, this.ctx.renderer.toneMappingExposure);
    u.pmFFClamp.value = this.opt.ffK > 0 && g > 0 ? (this.opt.ffK * 3.0) / g : 0;
    if (u.pmFFSpec) { const fs = this.ctx.params?.get?.('pmffspec'); u.pmFFSpec.value = fs && fs !== '0' && !this.headless ? 1 : 0; }   // deperf 41: photos only, films unchanged
    this.ff = +u.pmFFClamp.value.toFixed(4);
  }

  /** live tuning (benchmarks / UI): bounces, transmissive bounces, target spp, clamp, sun angle. Restarts accumulation. */
  setParams(o = {}) {
    if (!this.pt) return;
    const mat = this.pt.material;
    if (o.bounces) { this.opt.bounces = o.bounces; mat.bounces = o.bounces; }
    if (o.tb) { this.opt.tb = o.tb; mat.transmissiveBounces = o.tb; }
    // the stratified sample table is (bounces + transmissiveBounces + 5) dimensions wide: the translucency lobe
    // reads dimensions 17 / 18 (ptshader.js)
    if (mat.bounces + mat.transmissiveBounces < 14) { mat.transmissiveBounces = 14 - mat.bounces; this.opt.tb = mat.transmissiveBounces; }
    if (o.spp) this.opt.spp = o.spp;
    if (o.clamp) mat.uniforms.pmClamp.value = o.clamp;
    if (o.sunAngle) mat.uniforms.pmSunCos.value = Math.cos(THREE.MathUtils.degToRad(o.sunAngle));
    if (o.filterGlossy !== undefined) mat.filterGlossyFactor = o.filterGlossy;
    if (o.noalpha !== undefined) mat.uniforms.pmAlphaStart.value = o.noalpha ? 1e9 : this._alphaStart;
    if (o.ev !== undefined) this.opt.ev = o.ev;
    if (o.autoEx !== undefined) this.opt.autoEx = o.autoEx;
    if (o.exPct !== undefined) { this.opt.exPct = o.exPct; this._exAt = 0; }
    if (o.exW !== undefined) { this.opt.exW = o.exW; this._exAt = 0; }
    if (o.exGuard !== undefined) { this.opt.exGuard = o.exGuard; this._exAt = 0; }
    if (o.denoise !== undefined) { this.denoise = !!o.denoise; this.ui.setDenoise(this.denoise); }
    // r7 s2 (W1) in-page A/B of the corridor fill: { cor: { grade, K, desat, sheet, look } } rebuilds the analytic lights (cheap, no
    // scene rebuild) and the ptshader 26 uniforms (grade needs the shader compiled with ?pmcorgrade; grade false = stage-1 panels)
    if (o.keyStat !== undefined) { this.opt.keyStat = o.keyStat === 'median' ? 'median' : 'mean'; this.keyEV = 0; }
    if (o.keyMask !== undefined) { this.opt.keyMask = !!o.keyMask; this.keyEV = 0; }
    for (const k of ['crownLift', 'crownSun', 'crownD', 'crownB']) if (o[k] !== undefined) this.opt[k] = Math.max(0, +o[k] || 0);
    if (Array.isArray(o.crownW)) { const d = this._optDefaults.crownW; this.opt.crownW = [0, 1, 2, 3].map((i) => (Number.isFinite(o.crownW[i]) ? o.crownW[i] : d[i])); }
    if (Array.isArray(o.crownA)) { const d = this._optDefaults.crownA; this.opt.crownA = [0, 1, 2].map((i) => (Number.isFinite(o.crownA[i]) ? o.crownA[i] : d[i])); }
    if (['crownLift', 'crownSun', 'crownD', 'crownB', 'crownW', 'crownA'].some((k) => o[k] !== undefined)) this._crownUniforms();
    // r7 s2 cleanup (L1) in-page A/B of the understorey transport (needs the shader compiled with ?pmunderlift > 0)
    for (const k of ['underLift', 'underSun', 'underTree', 'underCut']) if (o[k] !== undefined) this.opt[k] = Math.max(0, +o[k] || 0);
    if (Array.isArray(o.underW)) { const d = this._optDefaults.underW; this.opt.underW = [0, 1, 2].map((i) => (Number.isFinite(o.underW[i]) ? o.underW[i] : d[i])); }
    if (['underLift', 'underW', 'underSun', 'underTree', 'underCut'].some((k) => o[k] !== undefined)) this._underUniforms();
    if ((o.sunSplit !== undefined || o.envWarm !== undefined) && this.envData) {   // W12 / L-wall-1 in-page A/B: new lighting env + lights (cheap)
      if (o.sunSplit !== undefined) this.opt.sunSplit = o.sunSplit;
      if (o.envWarm !== undefined) this.opt.envWarm = o.envWarm;
      if (!this.envData.raw) { console.warn('[photomode] env A/B needs the raw sky (?pmenvraw=1 or an env opt-in in the URL)'); }
      else {
        this.envData.envTex.dispose();
        this.envData = renderSky(this.ctx, { sunSplit: this.opt.sunSplit, envWarmK: this.opt.envWarm, raw: this.envData.raw });
        mat.envMapInfo.updateFrom(this.envData.envTex);
        mat.uniforms.pmEnvW.value = Math.PI * 1.5 * this.envData.meanL;
        if (!o.cor) o = { ...o, cor: {} };
      }
    }
    if (o.cor && this.lightData) {
      const c = o.cor;
      if (c.grade !== undefined) this.opt.corGrade = !!c.grade;
      if (c.K !== undefined) this.opt.corK = c.K;
      if (c.desat !== undefined) this.opt.corDesat = c.desat;
      if (c.sheet !== undefined) this.opt.corSheet = c.sheet;
      if (c.look !== undefined) this.opt.corLook = c.look;
      if (c.h !== undefined) this.opt.corH = c.h;
      if (c.ycap !== undefined) this.opt.corYcap = c.ycap;   // panel height over the floor (A/B; URL ?pmcorfillh)
      if (c.kd !== undefined) this.opt.corKd = c.kd;
      if (c.floor !== undefined) this.opt.corFloor = c.floor;
      if (c.ceil !== undefined) this.opt.corCeil = c.ceil;
      this.lightData = this._buildLights();
      mat.lights.updateFrom(this.lightData.list, []);
      this.lightData.fillTagged = applyRadii(mat.lights, this.lightData.radii, this.lightData.list, this.opt.fillDiff, this.opt.fillCover);
      mat.uniforms.pmPointStart.value = this.lightData.pointStart; mat.uniforms.pmPointEnd.value = this.lightData.pointEnd;
      this._corUniforms();
    }
    if (o.restart === 0) return;
    this.pt.reset(); this.samples = 0; this.tStart = performance.now(); this._exAt = 0; this._keyAt = 0; this._dnAt = -1; this._tw = null;
  }

  toggleDenoise() { this.denoise = !this.denoise; this.ui.setDenoise(this.denoise); this._dnAt = -1; }

  /** a photo exists (not building, not inside the metering pass, which traces the screens dark) */
  _photoReady() { return this.phase === 'render' && !(this._meter && !this._meter.done); }

  save() {
    if (!this._photoReady()) return;
    this._own(() => this._display(true));
    const canvas = this.ctx.renderer.domElement;
    const d = new Date(), p = (n) => String(n).padStart(2, '0');
    const name = `听雨园_${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}_${this.samples}spp.png`;
    canvas.toBlob((blob) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    }, 'image/png');
    this.ui.shutter();
  }

  toDataURL() { if (!this._photoReady()) return null; this._own(() => this._display(true)); return this.ctx.renderer.domElement.toDataURL('image/png'); }

  onResize() {
    if (!this.active || !this.pt) return;
    const size = this.ctx.renderer.getDrawingBufferSize(new THREE.Vector2());
    this.size = size;
    this.cam.aspect = size.x / size.y; this.cam.updateProjectionMatrix();
    this.pt.setSize(size.x, size.y); this.pt.setCamera(this.cam); this.pt.reset();
    this._setupDisplay();
    this.samples = 0; this._exAt = 0;
    this.refGrid = null;            // the reference grid has the old aspect: keep the last exposure match
  }

  stats() {
    return {
      active: this.active, phase: this.phase, error: this.error, samples: this.pt ? Math.floor(this.pt.samples) : 0, target: this.opt.spp,
      denoise: this.denoise, denoised: this.denoise && this.samples > 0, compiling: this.pt ? this.pt.isCompiling : false,
      exposure: { fogK: +this.fogK.toFixed(3), comp: +this.exComp.toFixed(3), k: this.opt.autoEx, gain: +this._gain().toFixed(3), camEV: +this.camEV.toFixed(3), camEVReadback: this.camEVReadback ?? null, key: this._keyInfo, filmKey: this._filmKeyInfo || null, fills: this.lightData ? { tagged: this.lightData.fillTagged ?? 0, mode: this.opt.fillDiff, cor: this.lightData.corFills ?? 0, grade: this._corInfo || null } : null, crownLift: this.opt.crownLift, crown: this.opt.crownLift > 0 ? { sun: this.opt.crownSun, D: this.opt.crownD, B: this.opt.crownB, W: this.opt.crownW, A: this.opt.crownA } : null, under: this._underInfo ? { k: this.opt.underLift, W: this.opt.underW, sun: this.opt.underSun, tree: this.opt.underTree, cut: this.opt.underCut, cnt: this._underInfo.cnt, names: this._underInfo.names } : null, sunSplit: this.envData?.sunSplit || null, envWarm: this.envData?.envWarm || null, ref: +this.refLum.toFixed(4), ev: this.opt.ev, exW: this.opt.exW, guard: this.opt.exGuard, alt: this._exAlt || null, glowK: this._glowK === null ? null : +this._glowK.toFixed(3), glowSheets: this._glowIdx.length, glowCells: this.glowMask ? this.glowMask.filter((v) => v > 0.04).length : 0, meter: this._meter, hist: this._exHist, dump: this.opt.exDump ? this._exDump || null : undefined },
      grade: this.grade ? { contrast: +this.grade.uniforms.uContrast.value.toFixed(3), sat: +this.grade.uniforms.uSat.value.toFixed(3), vignette: +this.grade.uniforms.uVignette.value.toFixed(3) } : null,
      haze: this.haze ? { on: !!this.srcPass?.uniforms.uHazeOn.value, ...(this.haze.stats || {}), ...(this._hazeM || {}) } : null,
      tone: { toneMapping: this.ctx.renderer.toneMapping, exposure: +this.ctx.renderer.toneMappingExposure.toFixed(4), skyMatch: this.opt.skyMatch, fogK: +this.fogK.toFixed(3) },
      bloom: this.bloom ? { mode: this.opt.bloom, on: this.bloom.enabled, live: this._liveChain(), sub: this.opt.bloomSub, threshold: +this.bloom.threshold.toFixed(3), strength: +this.bloom.strength.toFixed(3), radius: +this.bloom.radius.toFixed(3), clamp: this.bloom.materialHighPassFilter.uniforms.uBloomClamp.value, halation: !!this.expPass?.params.halation, halStrength: this.expPass ? +this.expPass.params.strength.toFixed(3) : null } : null,
      paperGlow: this.opt.paperGlow, fxOff: this._fxOff ? Object.keys(this._fxOff) : [], cameraFinish: !!this.finish,
      tilesPerFrame: this.tilesPerFrame, tileTiming: this._tileStats ? this._tileStats() : null, lens: this.lens || null, ffClamp: this.ff ?? null, ffK: this.opt.ffK, timings: this.timings, scene: this.sceneStats || null, bvh: this.bvhStats || null,
      seconds: this.tStart ? Math.round((performance.now() - this.tStart) / 100) / 10 : 0,
    };
  }

  // ------------------------------------------------------------------------------------------ per frame
  /** run fn with the renderer unlocked (see _suspend) */
  _own(fn) {
    const prev = this._allowRender;
    this._allowRender = true;
    try { return fn(); } finally { this._allowRender = prev; }
  }

  frame() {
    if (!this.active || this.headless) return;
    if (this.phase !== 'render') return;          // while building, the real-time view keeps rendering behind the overlay
    this._own(() => this._frame());
  }

  _frame() {
    const pt = this.pt;
    const now = performance.now();
    const interval = this._lastT ? now - this._lastT : 16;
    this._lastT = now;
    const done = pt.samples >= this.opt.spp;
    if (!done) {
      if (!pt.isCompiling) {
        // throughput controller: the frame interval is NOT a GPU measure (with other FX loaded the loop spends
        // ~60 ms per frame on their CPU work even though their draws are dropped), so tiles per frame climb while
        // samples / s improve (windows of ~0.8 s, direction reversed when it got worse), bounded so the overlay
        // stays responsive (average interval <= 140 ms). Tiles are only split when a single tile alone takes
        // so long that a GPU watchdog reset (Windows TDR, ~2 s) becomes a risk.
        const W = this._tw || (this._tw = { t: now, s: pt.samples, n: 0, sps: 0, dir: 1 });
        W.n++;
        if (now - W.t > 800) {
          const sps = (pt.samples - W.s) / ((now - W.t) / 1000), avg = (now - W.t) / W.n;
          if (sps < W.sps * 0.97) W.dir = -W.dir;
          W.sps = sps;
          let tpf = this.tilesPerFrame + W.dir * Math.max(1, Math.round(this.tilesPerFrame * 0.25));
          if (avg > 140) { tpf = Math.min(tpf, this.tilesPerFrame - 1); W.dir = -1; }
          else if (tpf < 1) { tpf = 1; W.dir = 1; }
          this.tilesPerFrame = Math.max(1, Math.min(64, tpf));
          if (!this._tileFix && this.tilesPerFrame === 1 && avg > 1200 && pt.tiles.x < 6) pt.tiles.set(pt.tiles.x + 1, pt.tiles.y + 1);
          W.t = now; W.s = pt.samples; W.n = 0;
        }
        if (this._tileFix) {   // r7 s3 parity ?pmtiles: fixed tiles through a FENCE-BOUNDED queue: ~100 ms of tiles in flight (2..8; ?pmtileq=<n> fixes
          // the depth), never a burst. 11-06 t10b: waiting for EVERY tile (syncGPU) cost x1.2 (hallInterior) .. x1.66 (westCourt): consecutive
          // tracer tiles overlap on the GPU (long-path tails), a wait per tile serialises them. tileTiming.tile = fence completion intervals.
          const gl = this.ctx.renderer.getContext(), Q = this._tileQ, now = performance.now();
          let nDone = 0, tLast = 0, tWin = 0, sMin = Infinity;
          while (Q.length && gl.getSyncParameter(Q[0].f, gl.SYNC_STATUS) === gl.SIGNALED) { const e = Q.shift(); gl.deleteSync(e.f); const t = now - Math.max(e.t, this._qLast); this._qLast = now; nDone++; tLast = t; sMin = Math.min(sMin, e.s ?? 0); if (t > 0) { tWin += t; this._tileRec(t, null); this._qEma = this._qEma ? 0.9 * this._qEma + 0.1 * t : t; } }
          // heavy picture -> split finer for the rest of the photo (next sample; the seed advances per sample, not per tile, so a grid change does
          // not change the image), up to 6 x 6. ?pmtilesplit=<ms> (11-06; r7v_s3: the 'ONE fence alone > 600 ms' test below never fired in 27
          // builds although 13 had intervals > 600 ms: rAF waits for the queued tiles, so ~2 fences signal per poll and share one interval):
          // split when the tiles of a poll AVERAGE > <ms> (interval / fences), counting only tiles of samples begun after the last split (the
          // grid is read per sample: tiles still queued in the old grid must not split it again). No ?pmtilesplit / =0: the earlier test.
          if (this._tileSplitMs > 0) {
            const each = nDone ? tWin / nDone : 0;
            if (nDone) { if (this._tileEachMs.length < 20000) this._tileEachMs.push(each); this._pollN[Math.min(nDone, 8) - 1]++; }
            if (each > this._tileSplitMs && sMin >= this._splitS && pt.tiles.x < 6) { pt.tiles.set(pt.tiles.x + 1, pt.tiles.y + 1); this._splitS = Math.ceil(pt.samples); (this._tileGrow ||= []).push([pt.tiles.x, Math.round(each), Math.floor(pt.samples), nDone]); console.warn(`[photomode] tiles ~${Math.round(each)} ms each on the GPU (${nDone} fences in ${Math.round(tWin)} ms) -> ${pt.tiles.x} x ${pt.tiles.y} tiles`); }
          } else if (nDone === 1 && tLast > 600 && pt.tiles.x < 6) { pt.tiles.set(pt.tiles.x + 1, pt.tiles.y + 1); (this._tileGrow ||= []).push([pt.tiles.x, Math.round(tLast), Math.floor(pt.samples)]); console.warn(`[photomode] tile ${Math.round(tLast)} ms on the GPU -> ${pt.tiles.x} x ${pt.tiles.y} tiles`); }
          const K = this._tileQn || Math.max(2, Math.min(8, Math.ceil(100 / Math.max(5, this._qEma || 50))));
          for (let n = 0; Q.length < K && pt.samples < this.opt.spp && n < 8; n++) { const s0 = Math.floor(pt.samples); pt.update(); Q.push({ f: gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0), t: performance.now(), s: s0 }); gl.flush(); }
          this._tileRec(null, performance.now() - now);
        } else if (this._tileTime) {   // ?pmtiletime: default scheduling, measured (each tile waited for -> its GPU time; the burst serialised)
          const r = this.ctx.renderer, f0 = performance.now();
          for (let i = 0; i < this.tilesPerFrame && pt.samples < this.opt.spp; i++) { const a = performance.now(); pt.update(); syncGPU(r); this._tileRec(performance.now() - a, null); }
          this._tileRec(null, performance.now() - f0);
        } else for (let i = 0; i < this.tilesPerFrame && pt.samples < this.opt.spp; i++) pt.update();
      } else pt.update();
    }
    if (!this._glChecked && !pt.isCompiling && pt.samples > 0) {
      try { this._glChecked = this._checkGL(); } catch (e) { console.error('[photomode]', e); this.error = String(e.message || e); this.phase = 'error'; this.ui.status('失败：' + this.error, 0); return; }
    }
    if (!this._compiledAt && !pt.isCompiling && pt.samples > 0) { this._compiledAt = now; this.timings.firstSample = Math.round(now - this.t0); this.timings.shaderCompile = Math.round(now - this._tracerT0); }
    this.samples = Math.floor(pt.samples);
    // METERING (glow sheets lit): the lit paper screens are lamp light in the live view's art-directed scale, and in
    // the photo they also light the porch, the steps and the rock in front of them, which the live view never does.
    // Measured with them on, the match keys on those (correctly) brighter surfaces and darkens the whole night frame
    // (hallFront 20.5: -0.46 EV, roof / rock / trees too dark). So the first samples are traced with the glow OFF
    // and only measure (2x2-pooled grid: low-spp noise would bias the percentile), the display keeps the frozen live
    // frame ('测光'); then the glow is set to the measured scale (x 1 / comp: after the exposure gain the screens
    // show the live glow and keep the live ratio to the facade) and the photo starts over with the exposure frozen.
    const M = this._meter;
    if (M && !M.done) {
      if (this.samples >= M.spp) {
        const q = this._matchRatio(2);
        this._exHist.push({ spp: this.samples, meter: 1, q: +q.toFixed(3), ...this._exAlt });
        if (q > 0) { this.exComp = THREE.MathUtils.clamp(q, 0.25, 64); this.fogK = THREE.MathUtils.clamp(1 / Math.pow(this.exComp, this.opt.autoEx), 0.25, 1.5); }
        M.done = true; M.comp = +this.exComp.toFixed(3); M.sec = +((now - this.tStart) / 1000).toFixed(1);
        this._setGlow(1 / Math.pow(this.exComp, this.opt.autoEx));
        pt.reset(); this.samples = 0; this._exAt = 0; this._keyAt = 0; this._dnAt = -1; this._tw = null;
      }
      if (!this._st || now - this._st > 200) { this._st = now; this.ui.status(pt.isCompiling ? '编译光追着色器…' : `测光 · ${this.samples} / ${M.spp}`, pt.isCompiling ? 0.96 : 0.97); }
      return;                                     // the canvas keeps the frozen live frame
    }
    // exposure match against the real-time reference at 4, 16, 64, 256 samples (frozen after a metering pass)
    if (this.opt.autoEx > 0 && this.refLum > 0 && !(M && this.opt.meterFreeze) && this.samples >= Math.max(4, this._exAt * 4)) {
      this._exAt = Math.max(1, this.samples);
      const q = this._matchRatio();
      this._exHist.push({ spp: this.samples, q: +q.toFixed(3), ...this._exAlt, q2: +this._matchRatio(2, this._lastGrids, false).toFixed(3) });
      if (q > 0) {
        this.exComp = THREE.MathUtils.clamp(q, 0.25, 64);
        // the mist keeps the live view's mist-to-surface ratio: the real-time fog colour is calibrated against the
        // real-time (unoccluded) lighting; where the traced garden is darker, the air in it is lit less too
        this.fogK = THREE.MathUtils.clamp(1 / Math.pow(this.exComp, this.opt.autoEx), 0.25, 1.5);
      }
    }
    // r7 fix1 (P4b): re-meter the key at 16, 64, 256 samples (after the match above), in _display on the displayed source
    // r7 s3 parity 11-09 ?pmexfin=1: the regular matches run at 4, 16, 64, 256 spp, so a 512-spp photo keeps the 256-spp gain and a 128-spp
    // page the 64-spp one. The library's stratified sampler moves the WHOLE frame's level with the sample set (ptshader #20 'pumping'), so
    // that gain carries a frame offset the finished image no longer has (deperf d18 hall, 4 repeats @128: gain x1.20, finished traced level
    // x1.09, displayed median x1.21; reference grid identical). One match on the image the gain is applied to cancels it. Cost: one grid
    // readback + sort. Not after a frozen metering pass (glow sheets are traced at the metered scale); films never get here (_exAt 1e12).
    if (this.opt.exFin && done && this.opt.autoEx > 0 && this.refLum > 0 && !(M && this.opt.meterFreeze) && this.samples > this._exAt) {
      this._exAt = this.samples;
      const q = this._matchRatio();
      this._exHist.push({ spp: this.samples, q: +q.toFixed(3), fin: 1, ...this._exAlt });
      if (q > 0) { this.exComp = THREE.MathUtils.clamp(q, 0.25, 64); this.fogK = THREE.MathUtils.clamp(1 / Math.pow(this.exComp, this.opt.autoEx), 0.25, 1.5); }
      if (this.opt.keyK > 0) { this._keyAt = this.samples; this._keyDue = true; }
    }
    if (this.opt.keyK > 0 && this.samples >= Math.max(16, this._keyAt * 4)) { this._keyAt = this.samples; this._keyDue = true; }
    this._display(false);
    if (!this._st || now - this._st > 200) {
      this._st = now;
      const t = (now - this.tStart) / 1000;
      if (pt.isCompiling) this.ui.status('编译光追着色器…', 0.96);
      else if (done) this.ui.status(`完成 · ${this.samples} 采样 · ${t.toFixed(0)} 秒`, 1);
      else this.ui.status(`采样 ${this.samples} / ${this.opt.spp} · ${t.toFixed(0)} 秒`, this.samples / this.opt.spp);
    }
  }

  // ------------------------------------------------------------------------------------------ build
  /** analytic lights of this photo (envlight.js buildLights) with the session's corridor-fill options */
  _buildLights() {
    const ctx = this.ctx;
    const sp = this.envData?.sunSplit;   // W12: the sun's share moved into the env lobe
    return buildLights(ctx, { portals: this.opt.portals, cutoff: ctx.params.get('pmcutoff') === '1', skyCol: this.envData.sideCol, sunScale: sp ? 1 - sp.f : 1, ...(Number.isFinite(this.opt.corH) ? { corH: this.opt.corH } : {}), corGrade: !!(this.opt.corGrade && this._corCompiled), ...(this.opt.corK !== null && this.opt.corK !== undefined ? { corridorFill: this.opt.corK } : {}) });
  }

  /** r7 s2 cleanup (L1): ptshader 31 uniforms (env k, sun k, cutoff, tree leaves crossable; receiver weights) */
  _underUniforms() {
    const u = this.pt?.material?.uniforms; if (!u || !u.pmUnder) return;
    const o = this.opt, on = o.underLift > 0;
    u.pmUnder.value.set(o.underLift, on ? o.underSun : 0, o.underCut, o.underTree);
    u.pmUnder2.value.set(o.underW[0], o.underW[1], o.underW[2], 0);
  }
  /** r7 s2 cleanup (L1): understorey class bits (ptshader 31) in MaterialsTexture texel 14 .b ABOVE the library's bits (1 vertex colours,
   *  2 flat shading, 4 fog volume; it reads only & 1 / & 2 / & 4): value += cls << 3 with cls 1 ground receiver, 2 culm / stem receiver,
   *  4 plant-leaf receiver, 8 crossable understorey leaf, 16 crossable tree leaf. Written only when the shader has patch 31. */
  _underClasses(mats) {
    this._underInfo = null;
    if (!underOn(new URLSearchParams(globalThis.location?.search || ''))) return;
    const mt = this.pt?.material?.materials, d = mt?.image?.data; if (!d) return;
    const cnt = { ground: 0, culm: 0, leaf: 0, occ: 0, tree: 0 }, names = {};
    mats.forEach((m, i) => {
      const n = m?.name || '';
      let c = 0;
      if (/^pm:(terrain_(?!lantern)|moss)/.test(n)) { c |= 1; cnt.ground++; }
      else if (/^pm:(bambooCulm|bananaStem)/.test(n)) { c |= 2; cnt.culm++; }
      else if (/^pm:(bambooLea|shrub|ground$|banana$)/.test(n)) { c |= 4; cnt.leaf++; }
      if (/^pm:(bambooLea|shrub|banana$)/.test(n)) { c |= 8; cnt.occ++; }
      if (/^pm:tree_leaf/.test(n)) { c |= 16; cnt.tree++; }
      if (!c) return;
      d[i * 188 + 58] += c * 8;
      names[n] = (names[n] || 0) + 1;
    });
    mt.needsUpdate = true;
    this._underInfo = { cnt, names };
  }
  /** r7 s3 W11: per-hit shore band uniforms (only when ptshader carries SHORE_HIT_GLSL) + class bit 32 on the baked terrain tiles */
  _shoreSetup(mats, list) {
    const u = this.pt?.material?.uniforms; if (!u?.pmShore) return;
    u.pmShore.value.set(0, 0, -1, 1);
    const O = this.ctx.water?.optics, b = O?.ripple?.field?.bounds;
    if (!this.opt.water.shoreHit || !b || !this.pt.material.fragmentShader.includes('pmShoreB')) return;
    void list;
    const mt = this.pt.material.materials, d = mt?.image?.data; if (!d) return;
    mats.forEach((m, i) => { if (/^pm:terrain_tile/.test(m?.name || '')) d[i * 188 + 58] += 32 * 8; });
    mt.needsUpdate = true;
    u.pmShore.value.set(1, O.waterY, -1, this.opt.water.shoreK); u.pmShoreB.value.set(b.x, b.y, b.z, b.w);
  }
  /** r7 s2 (W3d, fix1): ptshader 27 uniform (env k, sun k, crown depth D, boost) - only read when compiled in (?pmcrownlift) */
  _crownUniforms() {
    const u = this.pt?.material?.uniforms; if (!u || !u.pmCrown) return;
    const o = this.opt, on = o.crownLift > 0;
    u.pmCrown.value.set(o.crownLift, on ? o.crownSun : 0, o.crownD, o.crownB);
    if (u.pmCrown2) u.pmCrown2.value.set(o.crownW[1], o.crownW[0], o.crownW[2], o.crownW[3] ?? 0);
    if (u.pmCrown3) u.pmCrown3.value.set(o.crownA[0], o.crownA[1], o.crownA[2], 0);
  }
  /** r7 s2 (W1): ptshader 26 uniforms from lightData.cor (buildLights); none (stage-1 panels or no corridor) -> pmCorOn 0 */
  _corUniforms() {
    const u = this.pt?.material?.uniforms; if (!u || !u.pmCorOn) return;
    const c = this.lightData?.cor;
    if (!c || !this.opt.corGrade || !this._corCompiled || !this.opt.fillCover) { u.pmCorOn.value = 0; this._corInfo = null; return; }
    const segs = c.segs.slice(0, 6);
    u.pmCorN.value = segs.length;
    for (let i = 0; i < 6; i++) { const s = segs[i]; if (s) u.pmCorSeg.value[i].set(s[0], s[1], s[2], s[3]); else u.pmCorSeg.value[i].set(1e4, 1e4, 1e4, 1e4); }
    u.pmCorP.value.set(c.floorY, c.drip, this.opt.corLook, 1.5);
    const sheet = c.Kb > 0 ? this.opt.corSheet / c.Kb : 1, desat = this.opt.corDesat * c.day;
    u.pmCorK.value.set(c.A, c.B, sheet, desat);
    const h = Number.isFinite(c.corH) ? c.corH : 1.15;      // fix1: down-facing cut fades out 1.2 .. 1.4 m over the panel
    u.pmCorK2.value.set(this.opt.corYcap * c.day, this.opt.corKd * c.day, h + 1.2, h + 1.4);   // night: no cap / cut (stage-1)
    if (u.pmCorK3) u.pmCorK3.value.set(this.opt.corFloor * c.day, 0.25, 0.45, this.opt.corCeil * c.day);
    u.pmCorOn.value = 1;
    this._corInfo = { kd: +(this.opt.corKd * c.day).toFixed(3), ceil: +(this.opt.corCeil * c.day).toFixed(3), floor: +(this.opt.corFloor * c.day).toFixed(3), ycap: +(this.opt.corYcap * c.day).toFixed(3), K: c.K, Kb: +c.Kb.toFixed(3), day: +c.day.toFixed(3), A: +c.A.toFixed(3), B: +c.B.toFixed(3), sheet: +sheet.toFixed(3), desat: +desat.toFixed(3), look: this.opt.corLook, n: segs.length };
  }

  async _prepare() {
    const { ctx } = this;
    // r7 s3 (water): re-read per build so one page can A/B in-page variants (shots/r7/s3/wax/tools/vcap.mjs edits ctx.params);
    // the PM_SHORE define stays the page's (compile time: shoreCompiled from the URL); the band itself follows each build's params
    if (ctx.params) { const sc = this.opt.water?.shoreCompiled ?? this.opt.water?.shoreHit, w = waterOpts(ctx.params); this.opt.water = { ...w, shoreCompiled: sc, shoreHit: sc && w.shoreHit }; this.opt.puddle = puddleOpts(ctx.params); this.opt.hazeAov = ctx.params.get('pmhazeaov') === '1'; this.opt.haze = ctx.params.get('pmhaze') !== '0'; }
    const r = ctx.renderer;
    const T = (k, t0) => { this.timings[k] = Math.round(performance.now() - t0); };
    let t0 = performance.now();
    // r7 s3 GROUND V1 (photomode/gtarget.js, ?gtarget, DEFAULT OFF): the patch module and contact's junction GLSL are loaded on ?gtarget
    // pages only, BEFORE the tracer is created (groundPtPrepare compiles the junction branch in)
    // r7_s3_parity 11-11: explicit switches win; with the group on by default (groundpt.js GROUND_DEFAULT / ?pmgrounddef=1) a photo
    // gets ?gtarget=auto and a film (headless) stays as it is. The modules are loaded whenever the hook may be compiled into this
    // page's program, whatever this first build is (no page history).
    const GG = groundGroup(ctx.params, { headless: this.headless });
    const gtv = GG.target, gtOn = !!gtv;
    if ((gtOn || GG.byDefault) && this._GT === undefined) {
      try { this._GT = await import('./gtarget.js'); } catch (e) { console.warn('[photomode] gtarget module', e); this._GT = null; }
      try { const J = await import('../../../modules/contact/junction.js'); this._gtJn = { junction: { glsl: J.JUNCTION_GLSL, uniforms: J.JUNCTION_UNIFORMS, n: J.JUNCTION_N } }; } catch (e) { console.warn('[photomode] junction module', e); this._gtJn = null; }
    }
    // per build, BEFORE the bake is planned: the patch options and the group's strength (bake.js reads ctx.pmGround: no hook input
    // tiles, no MT_MESO_NOAO when the group is off for this picture)
    let GO0 = null, gK = 1, gErr = null;
    if (gtOn && this._GT) {
      try { GO0 = this._GT.gtargetOpts(ctx.params, ctx, { target: gtv, byDefault: GG.byDefault }); } catch (e) { gErr = e; GO0 = null; }
      if (gtv === 'auto') gK = GO0 ? (GO0.k ?? 1) : 0;   // no ground in range -> no patch and the hook off for this picture
    }
    if (GG.byDefault && !GG.active) gK = 0;   // a film under the default rule: the hook (if compiled into this page's program) returns at once
    ctx.pmGround = { on: GG.active && gK > 0, k: gK, patch: !!(GO0 && GO0.disp), tgt: !!GO0, byDefault: GG.byDefault };   // tgt: this build has a target patch (capture.js CAP_JN)
    if (!this.pt) this._createTracer();
    if (!this._pool) { try { this._pool = createPool(); } catch (e) { this._pool = null; } }
    // free the previous session's scene buffers first (peak VRAM: old + new would otherwise coexist)
    this._freeSceneBuffers();
    T('tracer', t0);
    // ---- environment + lights (snapshot of the current time of day)
    t0 = performance.now();
    this.envData?.envTex.dispose();
    this.envData = renderSky(ctx, { sunSplit: this.opt.sunSplit, envWarmK: this.opt.envWarm });
    const sunUp = ctx.env.sunElev > -3;
    const sunAngle = this.opt.sunAngle ?? (sunUp ? 7 : 3.5);
    this.lightData = this._buildLights();
    T('env', t0);
    // ---- flatten the scene
    t0 = performance.now();
    this.ui.status('整理场景…', 0.04); await yieldUI();
    // r5: the live scene is reshaped for the build and restored right after fillBuffers (the real-time loop is
    // suspended for that time; the video already runs it itself):
    //   1. foliage proxies (photomode/foliage.js, ?pmfol=0 off): the trees as the live view shows them from this
    //      camera — far card LOD, true leaves shaped near the camera, drops hidden
    //   2. scene diet (photomode/diet.js, ?pmdiet=0 off) within the budget (opt.dietVerts / dietBudget,
    //      ?pmbudgetv=<vertices> ?pmbudget=<MB>): protected trees, then by weighted angular size, sub-pixel units out;
    //      dropped ground cover is painted into the terrain bake (bake.js overlay)
    const cams = this.dietCams && this.dietCams.length ? this.dietCams : [this.cam];
    let diet = null, fol = null, dietSuspended = false, pud = null, twin = null, koi = null;
    if (!ctx.realtime.suspended) { ctx.suspendRealtime(true, []); dietSuspended = true; }
    // ?pmpondpin=1 (t22 fix 11-10): the live modules rewrote the koi / leaf matrices on every frame since enter() pinned them -> pin
    // again now that the live loop is suspended (the build below reads these matrices)
    if (this.opt.pondPin && (!this.headless || this.opt.pondPinFilm)) { try { this._pondUnpin?.(); this._pondUnpin = this._pondPin(); } catch (e) { console.warn('[photomode] pond pin (build)', e); } }
    let bake, reg, items, skipped, plan, buf;
    try {
    if (this.opt.fol) {
      const F = await import('./foliage.js');
      this.ui.status('植物代理…', 0.05);
      fol = await F.applyFoliage(ctx, cams);
      this.folStats = fol.stats;
    } else this.folStats = null;
    if (!this.active) return;
    // r7 s3 W5 / W6a (photomode/puddles.js, ?pmpuddle): puddle planes from the live puddle masks; their vertices come out of the
    // diet budget (built before the diet, attached to the scene after it)
    this.puddleStats = null;
    if (this.opt.puddle.on) {
      try { pud = buildPuddles(ctx, cams, this.opt.puddle); this.puddleStats = pud.stats; if (!pud.mesh) pud = null; }
      catch (e) { console.warn('[photomode] puddles', e); this.puddleStats = { err: String(e) }; pud = null; }
    }
    // r7 s3 W1 (photomode/water.js buildPondTwin, ?pmwater): the pond surface twin carrying the live world-space wind as vertex
    // normals; built before the diet (its vertices come out of the budget), swapped in after it
    // films with ?pmwaterfilm (tile re-drawn per frame): no twin (its vertex normals would stay frozen while the tile moves); the tile
    // then carries the pond-mean wind (applyPtWater twin: false), uniform but moving
    const filmWater = this.opt.water.film && !!(this.dietCams && this.dietCams.length);
    if (this.opt.water.on && this.opt.water.twin && !filmWater) {
      try {
        if (this._pondMesh === undefined) this._pondMesh = findPond(ctx.scene);
        const R = ctx.water?.optics?.ripple;
        if (this._pondMesh && R) { twin = buildPondTwin(ctx, cams, this.opt.water, this._pondMesh, windBase(R, this.opt.water).tileW); this.twinStats = twin.stats; if (!twin.mesh) twin = null; }
      } catch (e) { console.warn('[photomode] pond twin', e); this.twinStats = { err: String(e) }; twin = null; }
    } else this.twinStats = null;
    if (this.opt.diet || this._forceDiet) {
      const D = await import('./diet.js');
      const cost = D.sceneCost(ctx), verts = D.sceneVerts(ctx);
      this._sceneBefore = { MB: Math.round(cost / 1048576), verts };
      // always applied: under the budget it only drops sub-pixel units (angular size < minScore: far ground-cover tufts
      // go to the bake, tiny out-of-frustum details), over it the order of diet.js decides
      // r7 s3 parity: this photo's effective budget; after an attribute-limit overshoot (enter()) the post-diet growth this camera
      // measured stays free below the limit
      const capKeep = this._growthV != null ? Math.floor(ATTR_MAX_BYTES / 32) - this._growthV - ATTR_MARGIN_V : Infinity;
      diet = await D.applyDiet(ctx, cams, { budget: this._effB ?? this.opt.dietBudget, maxVerts: Math.min((this._effV ?? this.opt.dietVerts) - (pud ? pud.stats.verts : 0) - (twin ? twin.stats.verts : 0), capKeep) });
    }
    pud?.attach(); twin?.attach();
    // r7 s3 W3c (photomode/water.js buildKoiTwin, ?pmkoi): the frozen koi of a PHOTO (films: none, they swim)
    this.koiStats = null;
    if (this.opt.water.koi && !(this.dietCams && this.dietCams.length)) {
      try { koi = buildKoiTwin(ctx, this.opt.pondPin && (!this.headless || this.opt.pondPinFilm) ? { ...this.opt.water, pinT: ctx.env.uniforms.uTime.value } : this.opt.water); if (koi) { koi.attach(); this.koiStats = koi.stats; } } catch (e) { console.warn('[photomode] koi', e); koi = null; }   // ?pmpondpin: the twin at the pinned time (t22 fix)
    }
    // r6 (CONTRACT 11.9): one task per step — planBake / registry / collect / bake setup each take 50-250 ms on the
    // full scene and ran back to back as one 200-530 ms main-thread stretch
    await yieldUI(); pmMark('sess:bake');
    bake = planBake(ctx);
    if (diet?.overlay?.length) bake.overlay(diet.overlay);
    await yieldUI(); pmMark('sess:reg');
    reg = createRegistry(ctx, bake, { paperGlow: this.opt.paperGlow });
    await yieldUI(); pmMark('sess:collect');
    ({ items, skipped } = collect(ctx, reg.classify));
    await yieldUI(); pmMark('sess:setup');
    bake.setup(items.filter((it) => it.handlers.some((h) => h && h.kind === 'bake')).map((it) => it.mesh));
    // r7 s3 GROUND V1 target patch (?gtarget pages only): displaced ground + patch tiles + pebbles + re-seating rules for this build
    this._gt?.dispose?.(); this._gt = null; this.gtStats = null;
    this._gK = gK;   // the ground group's strength for this picture (gtarget.js nearK; automatic patch only; 0 for films under the default rule): -> groundPtBind -> uniform pmGK
    if (gtOn && this._GT) {
      try {
        if (gErr) throw gErr;
        const GO = GO0;   // gtargetOpts of this build (computed before the bake was planned; ?gtarget=auto read the picture's camera + the terrain height)
        if (GO && pud?.mesh) GO.planeMesh = pud.mesh;   // traced puddle planes of this build: the patch's ground goes under them (gtarget.js planeGrid)
        if (GO) { this.ui.status('目标地块…', 0.07); this._gt = await this._GT.buildTarget(ctx, bake, r, reg.classify, GO); items.push(...this._gt.items); this.gtStats = this._gt.stats; }
      } catch (e) { console.warn('[photomode] gtarget', e); this.gtStats = { err: String((e && e.stack) || e).slice(0, 400) }; this._gt = null; bake.patch = null; }
    }
    await yieldUI(); pmMark('sess:prepare');
    plan = await prepareItems(ctx, items, bake, (s) => this.ui.status(s, 0.08));
    if (this._gt?.reseat) plan.reseat = this._gt.reseat;
    if (!this.active) return;
    T('prepare', t0);
    // r7 s3 parity (planner 11-04, diet fallback): the diet keeps <= 36 M, but geometry added after it (bake tessellation near the
    // camera, camera-local refinement, material variants: +0.6-0.9 M, more at close rock poses) can push the flattened scene past the
    // attribute texture limit -> 'allocation' after the capture -> the old 60 % retry. Checked here, before the capture (cheap retry)
    { const kept = diet?.stats?.verts;
      if (Number.isFinite(kept)) this._growthV = Math.max(0, plan.V - kept);
      if (attrBytes(plan.V) > ATTR_MAX_BYTES) {
        const e = new Error(`traced scene over the GL attribute limit: ${(plan.V / 1e6).toFixed(2)} M > ${(ATTR_MAX_BYTES / 32e6).toFixed(2)} M vertices`);
        e.pmAttrCap = { V: plan.V, growth: this._growthV, dietKept: Number.isFinite(kept) ? kept : null };
        throw e;
      } }
    // per-vertex material capture with the real-time shaders (tints, wetness, emission, per-instance variation)
    t0 = performance.now();
    let cap = null;
    if (ctx.params.get('pmcapture') !== '0') {
      try { cap = await captureVertices(ctx, plan.jobs, plan.capTotal, this.cam, (s) => this.ui.status(s, 0.2)); }
      catch (e) { console.warn('[photomode] material capture failed, falling back to plain conversion', e); cap = null; }
    }
    if (!this.active) return;
    T('capture', t0);
    t0 = performance.now();
    buf = await fillBuffers(ctx, plan, reg, cap, (s) => this.ui.status(s, 0.3), halfTable());
    this._capMs = cap ? { ...cap.ms, jobs: cap.programs } : null;
    this._capIcol = cap ? { on: !!cap.icolOn, meshes: cap.icol || [], vc: cap.icolVc ?? null } : null;   // r7 s3 parity (capture.js CAP_ICOL)
    cap = null;
    this.dietStats = diet ? diet.stats : null;
    } finally {
      pud?.remove(); twin?.dispose(); twin = null; koi?.dispose(); koi = null;
      diet?.restore();
      fol?.restore();
      if (dietSuspended) ctx.suspendRealtime(false);
    }
    if (!this.active) return;
    T('convert', t0);
    // one GL texture holds the packed attributes: ~1.25 GB is the measured per-resource limit (ANGLE / D3D11)
    if (buf.attr.byteLength > ATTR_MAX_BYTES) throw new Error(`traced scene too large (${(buf.vertices / 1e6).toFixed(1)} M vertices) for one GL texture: allocation`);
    // material order [opaque | special | alpha-tested] (see ptshader.js: shadow-ray early out, in-traversal alpha)
    const ordered = this._orderMaterials(reg.materials, buf.matIndex);
    this._glowIdx = (reg.glowMaterials || []).map((m) => ordered.materials.indexOf(m)).filter((i) => i >= 0);
    this.sceneStats = { diet: this.dietStats || null, foliage: this.folStats || null, before: this._sceneBefore || null, budget: { verts: this._effV ?? this.opt.dietVerts, MB: Math.round((this._effB ?? this.opt.dietBudget) / 1048576), fallback: this._fallback || 0, why: this._fallbackWhy || null, trim: this._trim || null, growthV: this._growthV ?? null, capV: Math.floor(ATTR_MAX_BYTES / 32) }, meshes: buf.meshes, vertices: buf.vertices, triangles: buf.triangles, capture: { jobs: plan.jobs.length, texels: plan.capTotal, hit: buf.capHit, miss: buf.capMiss, ms: this._capMs || null, icol: this._capIcol || null }, materials: reg.materials.length, kinds: reg.stats, skipped, bakeTiles: bake.tiles.length, lamps: this.lightData.lamps, portals: this.lightData.portals, envMeanL: +this.envData.meanL.toFixed(3) };
    // ---- BVH (worker pool; reused when the flattened positions are unchanged)
    t0 = performance.now();
    const hash = hashPositions(buf.positions);
    let bvh = this.cache.bvh;
    if (!bvh || this.cache.hash !== hash) {
      this.cache.bvh = null; this.cache.bvhGeom = null;
      const geom = new THREE.BufferGeometry();
      geom.setAttribute('position', new THREE.BufferAttribute(buf.positions, 3));
      geom.setIndex(new THREE.BufferAttribute(buf.index, 1));
      bvh = await this._buildBVH(geom);
      if (!this.active) return;
      this.cache = { bvh, bvhGeom: geom, hash };
    } else if (this._pool) { for (const w of this._pool) w.terminate(); this._pool = null; }
    T('bvh', t0);
    // ---- upload
    t0 = performance.now();
    this.ui.status('上传几何与纹理…', 0.9); await yieldUI(); pmMark('sess:bvhtex');
    const mat = this.pt.material;
    mat.bvh.updateFrom(bvh);
    await yieldUI(); pmMark('sess:attr');   // r6 (11.9): BVH packing / attribute texture / texture arrays in separate tasks
    // r5: packed attributes (2 RGBA32UI layers, convert.js / ptshader.js 18) in our own texture
    const at = this._attrTexture();
    at.image = { data: buf.attr, width: buf.attrW, height: buf.attrH, depth: 2 };
    at.dispose(); at.needsUpdate = true;
    mat.materialIndexAttribute.updateFrom(new THREE.BufferAttribute(buf.matIndex, 1));
    await yieldUI(); pmMark('sess:tex');
    // textures (three arrays) + capture tiles
    if (!this.texArrays) this.texArrays = new TextureArrays(r, { small: 1024, big: this.opt.tex });
    this.texArrays.setShelter(ctx.rainOcc);
    // r7 s3 W1 / W2d / W3a (photomode/water.js, ?pmwater): the pond's wave + ring tile (a layer of the 1024² array, drawn by
    // textures.js through userData.pmRender) and the live optics on the BUILT pond material (materials.js is not edited)
    // (the stand-ins are found by their source material: reg.slot() returns the cached slot of a converted source)
    this.waterStats = null;
    if (this.opt.water.on) {
      try {
        if (this._pondMesh === undefined) this._pondMesh = findPond(ctx.scene);
        const pm = this._pondMesh, info = pm ? reg.slot(pm.material, { kind: 'water' }, pm) : null;
        const w = applyPtWater(ctx, info ? [reg.materials[info.base]] : [], { ...this.opt.water, twin: !!this.twinStats?.verts }, this._water); this._water = w; this.waterStats = w.stats;
      } catch (e) { console.warn('[photomode] water', e); this.waterStats = { err: String(e) }; }
    }
    if (pud) {
      try {
        const info = reg.slot(pud.material, { kind: 'water' }, pud.mesh);
        if (this._pondMesh === undefined) this._pondMesh = findPond(ctx.scene);
        const pi = this._pondMesh ? reg.slot(this._pondMesh.material, { kind: 'water' }, this._pondMesh) : null;
        const w = applyPtPuddles(ctx, info ? [reg.materials[info.base]] : [], this.opt.puddle, pi ? reg.materials[pi.base] : null);
        this.puddleStats = { ...this.puddleStats, mat: w.stats };
      } catch (e) { console.warn('[photomode] puddle material', e); this.puddleStats = { ...this.puddleStats, matErr: String(e) }; }
      pud.dispose(); pud = null;
    }
    this.texArrays.extra = this._gt ? this._gt.textures : null;   // r7 s3 GROUND V1: the patch layers (textures.js J2; null on every other page)
    const list = this.texArrays.collect(ordered.materials);
    this.texArrays.upload();
    await yieldUI(); pmMark('sess:mats');
    const [tS, tA, tB] = this.texArrays.textures;
    mat.uniforms.textures.value = tS; mat.uniforms.pmTextures2.value = tA; mat.uniforms.pmTextures3.value = tB;
    mat.uniforms.pmSplit.value = this.texArrays.split; mat.uniforms.pmSplit2.value = this.texArrays.split2;
    this.groundStats = groundPtOn() ? groundPtBind(mat, this.ctx, this.texArrays, this._gt || null, this._gK ?? 1) : null;   // r7 s3 GROUND step 2 (per build) + the V1 patch layers
    const sh = this.texArrays.shelterInfo;
    mat.uniforms.pmShelterLayer.value = sh && this.texArrays.shelterLayer >= 0 ? this.texArrays.shelterLayer : -1;
    if (sh) { mat.uniforms.pmShelterBounds.value.set(...sh.bounds); mat.uniforms.pmShelterRange.value.set(...sh.range); }
    mat.materials.updateFrom(ordered.materials, list);
    this._underClasses(ordered.materials);
    this._shoreSetup(ordered.materials, list);
    mat.uniforms.pmSpecialStart.value = ordered.specialStart; mat.uniforms.pmAlphaStart.value = ordered.alphaStart; this._alphaStart = ordered.alphaStart;
    mat.materials.needsUpdate = true;
    // glow sheets start dark: the exposure is metered without them, then they are lit at the metered scale (_frame)
    if (this._glowIdx.length || this.opt.meterAlways) {
      if (this.opt.autoEx > 0 && this.refLum > 0) { this._writeGlow(0); this._meter = { spp: this.opt.meterSpp, done: false, comp: 0 }; }
      else this._setGlow(1);
    }
    this.sceneStats.textures = this.texArrays.stats;
    this.sceneStats.water = this.waterStats;
    if (this.puddleStats) this.sceneStats.water = { ...(this.waterStats || {}), puddles: this.puddleStats };
    if (this.groundStats) this.sceneStats.groundpt = this.groundStats;
    if (this.gtStats) this.sceneStats.gtarget = this.gtStats;
    if (this.twinStats) this.sceneStats.water = { ...(this.sceneStats.water || {}), twin: this.twinStats };
    if (this.koiStats) this.sceneStats.water = { ...(this.sceneStats.water || {}), koi: this.koiStats };
    if (this.pondPinStats) this.sceneStats.water = { ...(this.sceneStats.water || {}), pondPin: this.pondPinStats };   // ?pmpondpin
    bake.dispose();
    // lights
    mat.lights.updateFrom(this.lightData.list, []);
    this.lightData.fillTagged = applyRadii(mat.lights, this.lightData.radii, this.lightData.list, this.opt.fillDiff, this.opt.fillCover);
    this._corUniforms();
    this._crownUniforms();
    this._underUniforms();
    mat.uniforms.pmPointStart.value = this.lightData.pointStart; mat.uniforms.pmPointEnd.value = this.lightData.pointEnd;
    mat.uniforms.pmSunCos.value = Math.cos(THREE.MathUtils.degToRad(sunAngle));
    // environment (lighting env importance-sampled; camera-visible sky analytic, uniforms snapshot)
    mat.envMapInfo.updateFrom(this.envData.envTex);
    mat.environmentIntensity = 1; mat.environmentRotation.identity();
    mat.uniforms.pmEnvW.value = Math.PI * 1.5 * this.envData.meanL;      // NEE: environment vs lights split
    mat.backgroundMap = null; mat.backgroundAlpha = 1; mat.backgroundIntensity = 1; mat.backgroundBlur = 0; mat.backgroundRotation.identity();
    for (const k in this.skyUniforms) { const v = this.ctx.env.skyUniforms[k].value; if (v && v.copy) this.skyUniforms[k].value.copy(v); else this.skyUniforms[k].value = v; }
    // fog (same values as the real-time height fog)
    const fog = ctx.scene.fog;
    if (fog && ctx.params.get('pmfog') !== '0') { mat.uniforms.pmFogColor.value.copy(fog.color); mat.uniforms.pmFogParams.value.set(fog.near, fog.far, 1); }
    else mat.uniforms.pmFogParams.value.set(0, 0, 0);
    mat.uniforms.pmFogInd.value = ctx.params.get('pmfogind') === '0' ? 0 : 1;   // r7 s3 W7 (read only once ptshader declares it)
    // lamp halos in mist / drizzle: drizzle scattering 0.012 1/m at rain = 1 (real drizzle is ~0.002; the live
    // fx 'volumetric' uses 0.04 — a path-traced forward lobe needs far less to read as a halo)
    mat.uniforms.pmScatter.value = this.opt.scatter;
    mat.uniforms.pmOutHaze.value = this.opt.outHaze;
    mat.uniforms.pmSkyFog.value = this.opt.skyMatch ? 1 : 0;
    { const liveHz = this.opt.outHazeLive ? ctx.registry?.walls?.haze : null; mat.uniforms.pmOutHazeP.value = liveHz || new THREE.Vector4(22, 0.0062, 0.82, 0); }
    mat.uniforms.pmRainSigma.value = 0.012 * (0.25 + (ctx.env.rain ?? 0.55));
    mat.bounces = this.opt.bounces; mat.transmissiveBounces = this.opt.tb; mat.filterGlossyFactor = 0.5;
    // camera / size
    this.pt.setSize(this.size.x, this.size.y);
    this.pt.setCamera(this.cam);
    // r7 s3 parity (planner 11-06, BSOD 0x119 VIDEO_SCHEDULER_INTERNAL_ERROR during PT renders): ?pmtiles=NxM fixes the tile grid and
    // renders them through a fence-bounded queue (~100 ms of tiles in flight, 2..8, ?pmtileq=<n>; one tile per draw); ?pmtiletime=1 only
    // MEASURES (syncGPU + timing per tile) with the default scheduling; ?pmupchunk=1 uploads the tracer textures one at a time, fenced,
    // with a short pause (see _precompile). Read per build.
    // DEFAULT ON since 2026-11-06 19:39Z (planner 11-06 BSOD 0x119 stability mitigation, freeze-exempt, image-equivalent: the tracer seed advances
    // once per full sample, not per tile): fixed 2 x 2 tiles through the fence-bounded queue (~100 ms in flight, never a burst; a tile
    // > ~600 ms splits the grid finer, up to 6 x 6) + chunked upload. t14: render x0.98 vs the old scheduling (westCourt 84.1 vs 85.8 s).
    // ?pmtiles=0&pmupchunk=0 = the old scheduling (2 x 2, adaptive tiles per frame up to 64 queued, one upload burst); ?pmtiles=3x3 etc.
    { const P = this.ctx.params, tq = String(P?.get?.('pmtiles') ?? '2x2').match(/^(\d+)x(\d+)$/i);
      this._tileFix = tq ? [Math.max(1, Math.min(16, +tq[1])), Math.max(1, Math.min(16, +tq[2]))] : null;
      this._tileTime = !!this._tileFix || P?.get?.('pmtiletime') === '1';
      this._upChunkOn = (P?.get?.('pmupchunk') ?? '1') !== '0';
      this._tileMs = []; this._frameMs = []; this._upChunk = null; this._tileEachMs = []; this._pollN = [0, 0, 0, 0, 0, 0, 0, 0]; this._splitS = 0;
      this._tileSplitMs = Math.max(0, parseFloat(P?.get?.('pmtilesplit') ?? '600') || 0);   // ?pmtilesplit=<ms>: split on the per-poll tile AVERAGE (see _tileFix);
      // DEFAULT 600 since 2026-11-09 03:43Z (freeze-exempt guard fix of the 19:39Z stability default; ?pmtilesplit=0 = the earlier 'one fence alone' test)
      { const gl = this.ctx.renderer.getContext(); for (const e of this._tileQ || []) { try { gl.deleteSync(e.f); } catch { /* lost */ } } }
      this._tileQ = []; this._qLast = 0; this._qEma = 0; this._tileGrow = null; this._tileQn = Math.max(0, Math.min(16, parseInt(P?.get?.('pmtileq') || '0', 10) || 0)); }
    this.pt.tiles.set(...(this._tileFix || [2, 2])); this._tw = null;
    this.pt.reset();
    this._setupDisplay();
    pmMark('sess:end');
    this._uploaded = true;
    T('upload', t0);
    this.sceneStats.mem = { attrMB: Math.round(buf.attr.byteLength / 1048576), posMB: Math.round(buf.positions.byteLength / 1048576) };
    if (this.pt.isCompiling) this.ui.status('编译光追着色器…', 0.96);
    await this._precompile();
  }

  /** r6 (CONTRACT 11.9): compile the tracer program for the state it is DRAWN in. three-gpu-pathtracer's 'recompilation'
   *  compileAsync runs with whatever target is bound (the canvas: sRGB output colour space) -> another program key than
   *  the float target the tiles draw into -> the first tile linked the real program synchronously (getProgramInfoLog
   *  blocked the main thread 23 s under load, ?pmtrace=1 probe shots/r6/video/chk/lk2_hallFront.json). Bound to the
   *  tracer's target here, the program compiles in the background (KHR_parallel_shader_compile) and is awaited. */
  async _precompile() {
    const r = this.ctx.renderer, pt = this.pt;
    if (!pt || !pt._fsQuad || !pt._primaryTarget) return;
    const t0 = performance.now();
    let uploaded = Promise.resolve();
    try {
      // the scene textures (BVH, packed attributes, material table, texture arrays, lights, environment: several GB)
      // are uploaded HERE and fenced: uploaded by the first tile instead, the GPU process digested them for ~22 s and
      // the first synchronous GL call after it (a program info log, a readback) blocked the main thread that long
      this.timings.texInit = this._upChunkOn ? await this._initTexturesChunked() : this._initTextures();
      const gl = r.getContext();
      if (gl.fenceSync) { const f = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0); gl.flush(); uploaded = this._fenceDone(f); }
      if (PM_GPUT) { const tU = performance.now(), ti = this.timings.texInit; uploaded = uploaded.then((v) => { pmGpuT('upload', performance.now() - tU, `fence wait after texInit ${typeof ti === 'number' ? ti : JSON.stringify(ti)} ms (chunked ${this._upChunkOn})`); return v; }); }   // r7 s3 parity ?pmgputime
    } catch (e) { console.warn('[photomode] texture init', e); }
    let compiled = Promise.resolve();
    try {
      const prev = r.getRenderTarget(), face = r.getActiveCubeFace(), level = r.getActiveMipmapLevel();
      r.setRenderTarget(pt._primaryTarget);
      try {
        pt.material.onBeforeRender();               // the final FEATURE_* defines, as update() sets them (a change recompiles bound to this target)
        compiled = r.compileAsync(pt._fsQuad._mesh); // the synchronous part creates the program with this target bound
      } finally { r.setRenderTarget(prev, face, level); }
    } catch (e) { console.warn('[photomode] precompile', e); }
    this.ui.status('编译光追着色器…', 0.96);
    try { await Promise.all([compiled, uploaded]); if (pt._compilePromise) await pt._compilePromise; } catch (e) { console.warn('[photomode] precompile', e); }
    this.timings.precompile = Math.round(performance.now() - t0);
    // warm-up draw: ANGLE (D3D11) builds the pixel executable for the bound output layout (5 float targets) at the
    // first DRAW, in the GPU process (~22 s for the tracer under load), and the next synchronous GL call waited for it
    // (a 4 kB program's info log blocked 22.4 s, probe chk/lk7_hallFront.json). One scissored 1-pixel tracer draw
    // here, fenced and awaited without blocking; the accumulation is reset afterwards.
    // While the GPU process compiles, every GL call that needs command-buffer space blocks the main thread (the live
    // view's next frame blocked 22.4 s in uniform4fv, probe chk/lk9_hallFront.json): the real-time loop is suspended
    // until the fence signals (the video suspends it itself).
    const t1 = performance.now(), ctx = this.ctx;
    let susp = false;
    try {
      if (!ctx.realtime?.suspended && ctx.suspendRealtime) { ctx.suspendRealtime(true, []); susp = true; }
      const T = pt._primaryTarget, prev = r.getRenderTarget(), face = r.getActiveCubeFace(), level = r.getActiveMipmapLevel();
      const sc = T.scissor.clone(), sct = T.scissorTest, ac = r.autoClear;
      T.scissor.set(0, 0, 1, 1); T.scissorTest = true; r.autoClear = false;
      try { r.setRenderTarget(T); pt._fsQuad.render(r); }
      finally { T.scissor.copy(sc); T.scissorTest = sct; r.autoClear = ac; r.setRenderTarget(prev, face, level); }
      const gl = r.getContext();
      if (gl.fenceSync) { const f = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0); gl.flush(); await this._fenceDone(f); }
      pt.reset();
      // ?pmwarm2=1 (r7 s3 parity 11-10, deperf; DEFAULT OFF): one REAL tile through pt.update() with its own fence, then reset again - the
      // first photo of a ground page had one 14.8 s tile pair right after the warm draw (driver first-use work inside the first timed
      // fence -> the grid auto-split); a leftover wait now lands here, outside the timed tiles
      // EXPLICIT ONLY (11-11, ticket D desk A/B): the dispatch puts a page's first INTERIOR photo into the state every later photo has
      // (tile time x1.37, raw radiance / 1.63), so it does not ride along with the ground group as a default
      if (ctx.params?.get?.('pmwarm2') === '1') {
        const tW = performance.now();
        pt.update();
        if (gl.fenceSync) { const f2 = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0); gl.flush(); await this._fenceDone(f2); }
        pt.reset();
        this.timings.warm2 = Math.round(performance.now() - tW);
      }
    } catch (e) { console.warn('[photomode] warm-up draw', e); }
    finally { if (susp) ctx.suspendRealtime(false); }
    this.timings.warmDraw = Math.round(performance.now() - t1);
  }

  /** r7 s3 parity ?pmtiles / ?pmtiletime: per-tile GPU time (syncGPU) and per-frame burst, capped */
  _tileRec(t, f) { if (t != null && (this._tileMs ||= []).length < 20000) this._tileMs.push(t); if (f != null && (this._frameMs ||= []).length < 20000) this._frameMs.push(f); }
  _tileStats() {
    if (!this._tileTime) return null;
    const s = (a) => { if (!a || !a.length) return null; const b = [...a].sort((x, y) => x - y), q = (p) => b[Math.min(b.length - 1, Math.floor(p * b.length))];
      return { n: b.length, mean: +(b.reduce((x, y) => x + y, 0) / b.length).toFixed(1), p50: +q(0.5).toFixed(1), p95: +q(0.95).toFixed(1), max: +b[b.length - 1].toFixed(1) }; };
    return { grid: this._tileFix || [this.pt.tiles.x, this.pt.tiles.y], fixed: !!this._tileFix, gridNow: [this.pt.tiles.x, this.pt.tiles.y], grow: this._tileGrow || null, tile: s(this._tileMs), each: s(this._tileEachMs), perPoll: this._tileSplitMs > 0 ? this._pollN : null, split: this._tileSplitMs || null, frame: s(this._frameMs), tilesPerFrame: this.tilesPerFrame, upChunk: this._upChunk };
  }
  /** r7 s3 parity ?pmupchunk: the same textures as _initTextures, one at a time, each fenced and followed by a 15 ms pause */
  async _initTexturesChunked() {
    const r = this.ctx.renderer, gl = r.getContext(), mat = this.pt.material, seen = new Set(), list = [];
    const add = (v) => { if (v && v.isTexture && !seen.has(v)) { seen.add(v); list.push(v); } };
    for (const k in mat.uniforms) {
      const v = mat.uniforms[k].value;
      if (!v || typeof v !== 'object') continue;
      if (v.isTexture) add(v);
      else if (!Array.isArray(v) && !ArrayBuffer.isView(v) && !v.isRenderTarget) for (const q of Object.values(v)) add(q);
    }
    const per = [];
    for (const t of list) {
      const a = performance.now(); r.initTexture(t);
      if (gl.fenceSync) { const f = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0); gl.flush(); await this._fenceDone(f); }
      per.push(Math.round(performance.now() - a));
      await new Promise((res) => setTimeout(res, 15));
    }
    this._upChunk = { n: list.length, ms: per, max: per.length ? Math.max(...per) : 0, sum: per.reduce((x, y) => x + y, 0) };
    return list.length;
  }

  /** upload every texture the tracer material references (uniform values and their struct members) now */
  _initTextures() {
    const r = this.ctx.renderer, mat = this.pt.material, seen = new Set();
    const add = (v) => { if (v && v.isTexture && !seen.has(v)) { seen.add(v); r.initTexture(v); } };
    for (const k in mat.uniforms) {
      const v = mat.uniforms[k].value;
      if (!v || typeof v !== 'object') continue;
      if (v.isTexture) add(v);
      else if (!Array.isArray(v) && !ArrayBuffer.isView(v) && !v.isRenderTarget) for (const q of Object.values(v)) add(q);
    }
    return seen.size;
  }

  /** resolves (deleting the sync) once the fence has signalled; non-blocking poll, 3 min cap, null -> resolves */
  _fenceDone(fence) {
    if (!fence) return Promise.resolve();
    const gl = this.ctx.renderer.getContext(), t0 = performance.now();
    return new Promise((res) => {
      const poll = () => {
        let st = gl.SIGNALED;
        try { if (!gl.isContextLost()) st = gl.getSyncParameter(fence, gl.SYNC_STATUS); } catch { /* lost */ }
        if (st === gl.SIGNALED || performance.now() - t0 > 180000) { try { gl.deleteSync(fence); } catch { /* lost */ } res(); }
        else setTimeout(poll, 50);
      };
      setTimeout(poll, 50);
    });
  }

  _orderMaterials(mats, matIndex) {
    const cls = mats.map((m) => ((m.alphaTest > 0 && (m.map || m.alphaMap)) ? 2 : (m.transparent || m.transmission > 0 || m.castShadow === false || m.side !== THREE.DoubleSide) ? 1 : 0));
    const order = [...mats.keys()].sort((a, b) => cls[a] - cls[b] || a - b);
    const perm = new Uint16Array(mats.length);
    order.forEach((old, nu) => { perm[old] = nu; });
    for (let i = 0; i < matIndex.length; i++) matIndex[i] = perm[matIndex[i]];
    let specialStart = 0, alphaStart = 0;
    for (const c of cls) { if (c === 0) specialStart++; if (c < 2) alphaStart++; }
    return { materials: order.map((i) => mats[i]), specialStart, alphaStart };
  }

  _createTracer() {
    const r = this.ctx.renderer;
    const pt = new PathTracingRenderer(r);
    // r7 s3 parity 11-09 ?pmstable=1 (DEFAULT OFF, A/B tool): the library's seeded sampler (stableNoise: seed 0 + seeded strata on every
    // reset) -> two renders of the same state are identical, so a small change is measurable below the ~0.7-0.8 same-state noise of the
    // desk film (planner gate 'desk incremental <= 0.5'). Read per build.
    // ?pmstable=photo (11-09 meter stability candidate): photos only, never films (headless) - a seeded film would repeat ONE noise pattern
    // on every frame (static grain).
    { const st = this.ctx.params?.get?.('pmstable'); if (st === '1' || (st === 'photo' && !this.headless)) pt.stableNoise = true; }
    // r7 s3 deperf 11-11 (root cause found with parity's ticket D desk A/B): the library's StratifiedSamplesTexture.reset() puts the
    // strata back in IDENTITY order and never reshuffles, so every seeded run after a page's first one walked strata 0, 1, 2, ...
    // (interiors about 1 / 1.6 dimmer, tiles x1.37 slower). null -> the next init() rebuilds the sampler fresh with seed 0 = every
    // seeded run like a first run. Reached only with stableNoise (?pmstable); unseeded pages and films never call reset().
    { const tex = pt.material.stratifiedTexture; tex.reset = function () { this.generator.seed = 0; this.sampler = null; }; }
    pt.tiles.set(2, 2);
    pt.alpha = false;
    // MRT accumulation target: radiance + denoiser AOVs (albedo, normal, distance / luminance moments)
    pt._primaryTarget.dispose();
    pt._primaryTarget = new THREE.WebGLRenderTarget(1, 1, { count: 5, format: THREE.RGBAFormat, type: THREE.FloatType, magFilter: THREE.NearestFilter, minFilter: THREE.NearestFilter, depthBuffer: false });
    const mat = pt.material;
    groundPtPrepare(this.ctx, this._gtJn || null);   // r7 s3 GROUND: builds PM_GROUND_GLSL on ?pmgroundpt pages (ptshader compiles it in only when groundPtOn()); ?gtarget pages: + contact's junction GLSL
    mat.fragmentShader = patchPathTracingShader(mat.fragmentShader, this.ctx.env.sky.material.fragmentShader);
    this._corCompiled = mat.fragmentShader.includes('pmCorGateAt');   // r7 s2 W1: ptshader 26 compiled in (corGradeOn)
    const dummy = new THREE.DataArrayTexture(new Uint8Array(4), 1, 1, 1); dummy.needsUpdate = true;
    mat.uniforms.pmTextures2 = { value: dummy };
    if (singleOn()) { mat.uniforms.pmAovPass = { value: 0 }; this._installSingle(pt); }   // ptshader 42: single-output tracer
    mat.uniforms.pmTextures3 = { value: dummy };
    mat.uniforms.pmSplit = { value: 0 };
    mat.uniforms.pmSplit2 = { value: 0 };
    // sky uniforms (snapshot at every enter: clouds must not drift while samples accumulate)
    this.skyUniforms = THREE.UniformsUtils.clone(this.ctx.env.skyUniforms);
    Object.assign(mat.uniforms, this.skyUniforms);
    mat.uniforms.pmSunCos = { value: Math.cos(THREE.MathUtils.degToRad(6)) };
    mat.uniforms.pmFogColor = { value: new THREE.Color(0, 0, 0) };
    mat.uniforms.pmFogParams = { value: new THREE.Vector3(0, 0, 0) };
    mat.uniforms.pmFogInd = { value: 1 };   // r7 s3 W7: fog in-scatter on indirect segments (ptshader patch 6 hook, M1; ?pmfogind)
    // r7 s3 W11: per-hit shore band (photomode/water.js SHORE_HIT_GLSL, inserted by ptshader under #ifdef PM_SHORE: M1 hook)
    mat.uniforms.pmShore = { value: new THREE.Vector4(0, 0, -1, 1) }; mat.uniforms.pmShoreB = { value: new THREE.Vector4(0, 0, 1, 1) };
    if (this.opt.water.shoreCompiled ?? this.opt.water.shoreHit) mat.defines = { ...(mat.defines || {}), PM_SHORE: 1 };
    // fog shelter map (rain-occlusion heights in a layer of the 1024² texture array, see textures.js)
    mat.uniforms.pmShelterLayer = { value: -1 };
    mat.uniforms.pmShelterBounds = { value: new THREE.Vector4(0, 0, 1, 1) };
    mat.uniforms.pmShelterRange = { value: new THREE.Vector2(0, 1) };
    mat.uniforms.pmClamp = { value: 10 };
    mat.uniforms.pmFFClamp = { value: 0 };    // r7 (P2) ptshader 21, set per frame (_updateFF)
    mat.uniforms.pmFFSpec = { value: 0 };     // r7 s3 GROUND step 1 (deperf ptshader 41, ?pmffspec, DEFAULT OFF): 1 = photos only (_updateFF)
    mat.uniforms.pmSkyFog = { value: 0 };     // r7: camera-visible sky also into the mist AOV (sky parity, SourceShader)
    mat.uniforms.pmDofCap = { value: 0 };     // r7 (P3) ptshader 22, set with the lens (_setLens)
    mat.uniforms.pmDofSide = { value: 0 };    // r7 (P3) ptshader 22: 0 both sides, 1 near, 2 far
    mat.uniforms.pmPortalMir = { value: new THREE.Vector2(0.06, 0.12) };   // r7 (P1) ptshader 24 (set in _setLens)
    mat.uniforms.pmDecor = { value: 0 };     // r6: decorrelated sampler (ptshader.js 20), set by the 视频 preset
    if (groundPtOn()) { groundPtUniforms(mat); pmEnvPackInstall(mat); }   // r7 s3 GROUND step 2: pmGAB / pmGNoiseL / pmGSun / pmGFade / pmGTexK + deperf's packed env weights (pmEnvPk: the sampler unit pmGAB takes)
    // r5: aerial perspective outside the garden walls (ptshader.js 19; ?pmouthaze=<k>, 0 = off)
    const G = this.ctx.layout?.GARDEN || { minX: -28, maxX: 28, minZ: -22, maxZ: 22 };
    mat.uniforms.pmOutHaze = { value: 1 };
    // r7: the walls module's live haze constants (shared Vector4, follows live tuning), set per photo (opt.outHazeLive)
    mat.uniforms.pmOutHazeP = { value: new THREE.Vector4(22, 0.0062, 0.82, 0) };
    mat.uniforms.pmGardenHalf = { value: new THREE.Vector2(Math.max(-G.minX, G.maxX) + 0.7, Math.max(-G.minZ, G.maxZ) + 0.7) };
    mat.uniforms.pmEnvW = { value: 1 };
    mat.uniforms.pmScatter = { value: 0 };
    mat.uniforms.pmRainSigma = { value: 0 };
    mat.uniforms.pmPointStart = { value: 0 };
    mat.uniforms.pmPointEnd = { value: 0 };
    mat.uniforms.pmSpecialStart = { value: 0 };
    // r7 s2 (W1) ptshader 26: graded corridor fill (set by _corUniforms; pmCorOn 0 = stage-1 behaviour)
    mat.uniforms.pmCorOn = { value: 0 };
    mat.uniforms.pmCorN = { value: 0 };
    mat.uniforms.pmCorSeg = { value: Array.from({ length: 6 }, () => new THREE.Vector4(1e4, 1e4, 1e4, 1e4)) };
    mat.uniforms.pmCorP = { value: new THREE.Vector4(0.3, 1.4, 0.35, 1.5) };
    mat.uniforms.pmCorK = { value: new THREE.Vector4(1, 0, 1, 0) };
    mat.uniforms.pmCorK2 = { value: new THREE.Vector4(0, 0, 0, 0) };
    mat.uniforms.pmCorK3 = { value: new THREE.Vector4(0, 0.25, 0.45, 0) };   // fix1: pale floor (off until _corUniforms)
    mat.uniforms.pmCrown = { value: new THREE.Vector4(0, 0, 1.5, 1) };
    mat.uniforms.pmCrown2 = { value: new THREE.Vector4(0.85, 0.45, 1, 0) };      // r7 s2 (W3d) ptshader 27 (compiled in with ?pmcrownlift only)
    mat.uniforms.pmCrown3 = { value: new THREE.Vector4(0.45, 0.62, 0, 0) };      // fix1 resume: leaf-colour gate (off until _crownUniforms)
    mat.uniforms.pmUnder = { value: new THREE.Vector4(0, 0, 0.02, 0) };          // r7 s2 cleanup (L1) ptshader 31 (compiled in with ?pmunderlift only)
    mat.uniforms.pmUnder2 = { value: new THREE.Vector4(1, 1, 1, 0) };
    mat.uniforms.pmAlphaStart = { value: 1e9 };
    mat.backgroundMap = null;
    mat.bounces = this.opt.bounces; mat.transmissiveBounces = this.opt.tb; mat.filterGlossyFactor = 0.5;
    mat.defines.FEATURE_DOF = 1; mat.defines.FEATURE_BACKGROUND_MAP = 0; mat.defines.FEATURE_FOG = 0; mat.defines.BVH_STACK_DEPTH = 64;
    if (this.ctx.params.has('pmdebug')) mat.defines.PM_DEBUG = parseInt(this.ctx.params.get('pmdebug'), 10) || 1;
    // -> 'recompilation' -> async compile overlaps the scene build. r6 (11.9): with the tracer's own float MRT target
    // bound, so the program has the key of the tile draws (canvas bound = sRGB output + tone mapping: another program,
    // linked synchronously at the first tile; see _precompile)
    {
      const prev = r.getRenderTarget(), face = r.getActiveCubeFace(), level = r.getActiveMipmapLevel();
      r.setRenderTarget(pt._primaryTarget);
      try { mat.needsUpdate = true; } finally { r.setRenderTarget(prev, face, level); }
    }
    this._tracerT0 = performance.now(); this._compiledAt = 0;
    this.pt = pt;
    this._attrTexture();                 // usampler2DArray from the first compile on (ptshader.js 18)
  }

  /** ptshader 42 (2026-11-15, DEFAULT ON, ?pmsingle=0 = old MRT tracer): ANGLE D3D11 rebuilds an MRT program's pixel shader for the
   *  bound draw-buffer layout at its first draw, synchronously in the GPU process (46 s for this tracer, cold, Edge 157) - a visible
   *  window's GPU watchdog kills the GPU process ('WebGL 上下文丢失', the client's 11-15 00:09 crash dump). The tracer now draws ONE
   *  target per pass: pass 0 (full path) -> _pmS = radiance + packed mist, pass 1 (first-hit AOVs, ends there) -> _pmA = packed
   *  albedo / normal / distance; then a small MRT program blends both into the unchanged 5-target accumulation (_primaryTarget) with
   *  the library's NormalBlending weight. Same seed / strata in both passes = the AOVs of the same primary ray as before. */
  _installSingle(pt) {
    const q = pt._fsQuad, base = q.render.bind(q);
    const mk = () => new THREE.WebGLRenderTarget(1, 1, { format: THREE.RGBAFormat, type: THREE.FloatType, magFilter: THREE.NearestFilter, minFilter: THREE.NearestFilter, depthBuffer: false });
    pt._pmS = mk(); pt._pmA = mk();
    const acc = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, transparent: true, blending: THREE.NormalBlending, depthTest: false, depthWrite: false,
      uniforms: { tS: { value: pt._pmS.texture }, tA: { value: pt._pmA.texture }, uOpacity: { value: 1 } },
      vertexShader: 'void main() { gl_Position = vec4( position.xy, 0.0, 1.0 ); }',
      fragmentShader: `precision highp float; precision highp sampler2D;
        layout( location = 0 ) out highp vec4 pmOutColor;
        layout( location = 1 ) out highp vec4 pmOutAlbedo;
        layout( location = 2 ) out highp vec4 pmOutNormal;
        layout( location = 3 ) out highp vec4 pmOutAux;
        layout( location = 4 ) out highp vec4 pmOutFog;
        uniform sampler2D tS, tA; uniform float uOpacity;
        float hi( float v, float d ) { return floor( v / d ); }
        void main() {
          ivec2 p = ivec2( gl_FragCoord.xy );
          vec4 S = texelFetch( tS, p, 0 ), A = texelFetch( tA, p, 0 );
          if ( S.w < 0.0 || A.w < 0.0 ) {   // ptshader 40: dropped sample = alpha 0 everywhere (the accumulation keeps its value)
            pmOutColor = vec4( 0.0 ); pmOutAlbedo = vec4( 0.0 ); pmOutNormal = vec4( 0.0 ); pmOutAux = vec4( 0.0 ); pmOutFog = vec4( 0.0 ); return;
          }
          float w = S.w, a0 = 1.0;
          if ( w >= 16777216.0 ) { a0 = 0.0; w -= 16777216.0; }
          float e = hi( w, 262144.0 ); w -= e * 262144.0;
          float fr = hi( w, 4096.0 ); w -= fr * 4096.0;
          float fg = hi( w, 64.0 ); float fb = w - fg * 64.0;
          vec3 fog = vec3( fr, fg, fb ) / 63.0 * exp2( e - 40.0 );   // packed 0 (no mist) decodes to 0
          float ar = hi( A.x, 4096.0 ), ag = A.x - ar * 4096.0, ab = hi( A.y, 4096.0 ), ox = A.y - ab * 4096.0, nl = hi( A.z, 4096.0 ), oy = A.z - nl * 4096.0;
          vec3 alb = vec3( ar, ag, ab ) / 4095.0 * 4.0;
          vec2 o = vec2( ox, oy ) / 4095.0 * 2.0 - 1.0;
          vec3 n = vec3( o, 1.0 - abs( o.x ) - abs( o.y ) );
          if ( n.z < 0.0 ) n.xy = ( 1.0 - abs( n.yx ) ) * vec2( n.x >= 0.0 ? 1.0 : - 1.0, n.y >= 0.0 ? 1.0 : - 1.0 );
          n = normalize( n ) * ( nl / 4095.0 * 2.0 );   // the raw (not exactly unit) shading normal, as the old MRT tracer averaged it
          float L = dot( S.rgb, vec3( 0.2126, 0.7152, 0.0722 ) );
          pmOutColor = vec4( S.rgb, a0 * uOpacity );
          pmOutAlbedo = vec4( alb, uOpacity );
          pmOutNormal = vec4( n, uOpacity );
          pmOutAux = vec4( A.w, L, L * L, uOpacity );
          pmOutFog = vec4( fog, uOpacity );
        }`,
    });
    const accQuad = new FullScreenQuad(acc);
    pt._pmAccQuad = accQuad;
    const pass = (r, T, tgt, k) => {
      if (T.width !== tgt.width || T.height !== tgt.height) T.setSize(tgt.width, tgt.height);
      T.scissor.copy(tgt.scissor); T.viewport.copy(tgt.viewport); T.scissorTest = true;
      q.material.uniforms.pmAovPass.value = k;
      r.setRenderTarget(T); r.setScissorTest(true); base(r);
    };
    q.render = (r) => {
      const tgt = r.getRenderTarget();
      if (tgt !== pt._primaryTarget) return base(r);
      const m = q.material, op = m.opacity, bl = m.blending, sct = r.getScissorTest();
      try {
        m.blending = THREE.NoBlending; m.opacity = 1;
        pass(r, pt._pmS, tgt, 0);
        pass(r, pt._pmA, tgt, 1);
      } finally { m.blending = bl; m.opacity = op; m.uniforms.pmAovPass.value = 0; }
      acc.uniforms.uOpacity.value = op;
      r.setRenderTarget(tgt); r.setScissorTest(sct);
      accQuad.render(r);
    };
  }

  async _buildBVH(geom) {
    const tris = geom.index.count / 3;
    const label = `构建 BVH · ${(tris / 1e6).toFixed(1)}M 三角形`;
    this.ui.status(label + '…', 0.5);
    try {
      const pool = this._pool; this._pool = null;
      const { bvh, stats } = await buildBVHParallel(geom, { leaf: this.opt.leaf, pool, progress: (p, t) => this.ui.status(`${label} · ${t}`, 0.5 + 0.38 * p) });
      this.bvhStats = stats;
      return bvh;
    } catch (e) {
      console.warn('[photomode] parallel BVH failed, building on the main thread (CENTER)', e);
      await yieldUI();
      this.bvhStats = { fallback: String(e.message || e) };
      return new MeshBVH(geom, { strategy: CENTER, maxLeafTris: 4, indirect: true });
    }
  }

  // ------------------------------------------------------------------------------------------ exposure
  // The photo is exposed like the live view: same base exposure + the live auto-exposure offset (fx 'camera'),
  // times a match of the traced frame to the real-time frame. An average is the wrong statistic: true occlusion
  // makes the tracer 1-3 EV darker inside tree crowns, under eaves and in corners (matching the average then
  // over-brightens everything else and turns the sky into a milky veil), while a daylit room is ~5 EV darker
  // everywhere (the real-time rooms get fake fill light). Both frames are reduced to a 320-wide grid; over the
  // cells that are not sky (distance AOV), the 25th weighted percentile (weight sqrt(L_rt)) of log2(rt / pt)
  // picks the surfaces where both renderers agree best: open, directly lit ones (never more than 0.6 EV below the
  // median match: mood guard, see _matchRatio).
  _grid(tex, w, h, raw = false) {
    const r = this.ctx.renderer;
    const gw = 320, gh = Math.max(1, Math.round(320 * this.size.y / this.size.x));
    if (!this._redRT || this._redRT.width !== gw || this._redRT.height !== gh) {
      this._redRT?.dispose();
      this._redRT = new THREE.WebGLRenderTarget(gw, gh, { type: THREE.FloatType, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
      this._redQuad = this._redQuad || new FullScreenQuad(ReduceShader);
    }
    // 4x4 taps spread over the source block of each grid cell
    ReduceShader.uniforms.tSrc.value = tex; ReduceShader.uniforms.uTexel.value.set(Math.max(1, w / gw) / 4 / w, Math.max(1, h / gh) / 4 / h);
    const prev = r.getRenderTarget(), prevTM = r.toneMapping;
    r.toneMapping = THREE.NoToneMapping;
    r.setRenderTarget(this._redRT); this._redQuad.render(r);
    const px = new Float32Array(gw * gh * 4);
    r.readRenderTargetPixels(this._redRT, 0, 0, gw, gh, px);
    r.setRenderTarget(prev); r.toneMapping = prevTM;
    if (raw) return px;
    const L = new Float32Array(gw * gh);
    for (let i = 0; i < L.length; i++) { const l = 0.2126 * px[i * 4] + 0.7152 * px[i * 4 + 1] + 0.0722 * px[i * 4 + 2]; L[i] = Number.isFinite(l) ? Math.max(0, l) : 0; }
    return L;
  }
  /** the real-time frame (all materials, lamps, IBL, fog; no AO / bloom / grade) on the exposure grid */
  _referenceGrid() {
    const r = this.ctx.renderer;
    const w = 640, h = Math.max(1, Math.round(640 * this.size.y / this.size.x));
    const rt = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, depthBuffer: true, samples: 0 });
    const cam = this.cam.clone(); cam.aspect = w / h; cam.updateProjectionMatrix();
    const prev = r.getRenderTarget();
    // r5: without the weather root (rain, mist, veil): the traced radiance has none of it, and its haze is
    // composited on top of the matched photo (haze.js) — in the reference it biased the match upward
    const wx = this.opt.haze ? this.ctx.scene.children.find((c) => c.name === 'weather' && c.visible) : null;
    if (wx) wx.visible = false;
    try { r.setRenderTarget(rt); r.clear(); r.render(this.ctx.scene, cam); } finally { if (wx) wx.visible = true; r.setRenderTarget(prev); }
    const g = this._grid(rt.texture, w, h);
    // coverage of the visible glow sheets (same depth buffer: occluded paper does not count)
    this.glowMask = null;
    if (this._glowMeshes.length) {
      const white = new THREE.MeshBasicMaterial({ color: 0xffffff, depthWrite: false, depthFunc: THREE.LessEqualDepth, toneMapped: false, fog: false });
      const cc = r.getClearColor(new THREE.Color()), ca = r.getClearAlpha(), prevTM = r.toneMapping;
      r.setRenderTarget(rt); r.setClearColor(0x000000, 1); r.clear(true, false, false); r.toneMapping = THREE.NoToneMapping;
      for (const m of this._glowMeshes) {
        const mat = m.material;
        white.side = mat.side;
        m.material = white;
        try { r.render(m, cam); } finally { m.material = mat; }
      }
      r.setRenderTarget(prev); r.setClearColor(cc, ca); r.toneMapping = prevTM;
      white.dispose();
      this.glowMask = this._grid(rt.texture, w, h);
    }
    rt.dispose();
    return g;
  }
  /**
   * robust exposure ratio rt / pt (see above); 0 when undetermined. Cell weight = L_rt^exW (default sqrt).
   * Fix round: luminance weighting (exW = 1) was measured and rejected — where the traced bright cells are darker
   * it raises the gain (hallFront 18.6: comp 1.40 -> 1.78) without fixing the lit paper screens; those are now
   * matched by construction (glow sheets, see _frame) and masked out of the statistic (glow coverage, any cell
   * of a pooled block). pool = 2: 2x2 blocks of grid cells (low-spp metering pass: 4x the samples per cell).
   * this._exAlt keeps the ratio for both weightings (stats / A-B without re-rendering).
   * grids: reuse the readbacks of the previous call (history / A-B, no GPU work).
   * MOOD GUARD (fix round): the low percentile trusts the frame to contain surfaces both renderers light alike.
   * A frame without them (hallFrontClose at dusk, fx=all: everything outside the lit screens is eave-shaded
   * woodwork with the live view's unoccluded sky fill, plus a lamp-lit room behind the door that the live GI keeps
   * murky) keys on the room and drops the facade ~1 EV below the live view. The ratio is therefore never below
   * q50 x 2^-G: the median surface stays within G stops (0.6) of the live view, true occlusion may darken the rest.
   * Measured spread q50 / q25 over 12 views x times: 0.15-0.57 EV in most (guard idle), 0.70-0.96 EV in
   * ov18.6 / hf14 / hfc14 / hfc18.6 (lifted by 0.1-0.36 EV).
   */
  _matchRatio(pool = 1, grids = null, setAlt = true, pctQ = this.opt.exPct, wQ = this.opt.exW, guard = this.opt.exGuard) {
    const ref = this.refGrid;
    if (!ref) return 0;
    let g = grids;
    if (!g) {
      const T = this.pt._primaryTarget.textures;
      g = {
        pt: this._grid(T[0], this.size.x, this.size.y),
        aux: this._grid(T[3], this.size.x, this.size.y, true),       // x = first-hit distance (1e4 = sky)
        fog: this._grid(T[4], this.size.x, this.size.y),             // sky-lit mist in-scatter (both renderers)
      };
      this._lastGrids = g;
    }
    const { pt, aux, fog } = g;
    if (pt.length !== ref.length) return 0;
    const gw = this._redRT.width, gh = this._redRT.height;
    const xs = [], as = [], gm = this.glowMask && this.glowMask.length === ref.length ? this.glowMask : null;
    for (let y = 0; y + pool <= gh; y += pool) {
      for (let x = 0; x + pool <= gw; x += pool) {
        let a = 0, b = 0, ok = true;
        for (let j = 0; j < pool && ok; j++) {
          for (let i = 0; i < pool; i++) {
            const c = (y + j) * gw + x + i;
            if (!(aux[c * 4] < 2000) || (gm && gm[c] > 0.04)) { ok = false; break; }   // sky / glow sheet
            a += ref[c] - fog[c]; b += pt[c] - fog[c];
          }
        }
        a /= pool * pool; b /= pool * pool;
        if (!ok || a < 1e-4 || b < 1e-6) continue;
        xs.push(Math.log2(a / b)); as.push(a);
      }
    }
    if (xs.length < 64) return 0;
    const order = xs.map((_, i) => i).sort((i, j) => xs[i] - xs[j]);
    const pct = (e, q = pctQ) => {
      let wsum = 0;
      const ws = as.map((a) => { const w = Math.pow(a, e); wsum += w; return w; });
      let acc = 0;
      for (const i of order) { acc += ws[i]; if (acc >= wsum * q) return Math.pow(2, xs[i]); }
      return 0;
    };
    const med = guard < 16 ? pct(wQ, 0.5) : 0;
    // r7 s3 parity ?pmexrej: drop the PT-bright tail (xs < log2(weighted median) - T; lowest first, <= cap of the weight), then the quantile
    const rej = (T, cap) => {
      const w = as.map((a) => Math.pow(a, wQ)); let wsum = 0; for (const v of w) wsum += v;
      const mL = Math.log2(pct(wQ, 0.5) || 1); let dW = 0, k = 0;
      for (const i of order) { if (xs[i] >= mL - T || dW + w[i] > cap * wsum) break; dW += w[i]; k++; }
      let acc = 0, q = 0; const tot = wsum - dW;
      for (let n = k; n < order.length; n++) { const i = order[n]; acc += w[i]; if (acc >= tot * pctQ) { q = Math.pow(2, xs[i]); break; } }
      return { lo: q, res: Math.max(q, med * Math.pow(2, -guard)), share: wsum > 0 ? dW / wsum : 0, n: k };
    };
    const R = this.opt.exRej ? rej(this.opt.exRej.T, this.opt.exRej.cap) : null;
    const lo = R ? R.lo : pct(wQ);
    const res = Math.max(lo, med * Math.pow(2, -guard));
    if (setAlt) { const r1 = rej(1, 0.3), r15 = rej(1.5, 0.3); this._exRejAlt = { r10: +r1.res.toFixed(3), r10s: +r1.share.toFixed(3), r15: +r15.res.toFixed(3), r15s: +r15.share.toFixed(3), ...(R ? { rejOn: this.opt.exRej, rejShare: +R.share.toFixed(3), rejN: R.n } : {}) }; }
    if (setAlt && pool === 1 && this.opt.exDump) this._exDump = { n: xs.length, pctQ, wQ, guard, xs: Array.from(xs, (v) => +v.toFixed(4)), as: Array.from(as, (v) => +v.toPrecision(5)) };
    if (setAlt) this._exAlt = { w05: +pct(0.5).toFixed(3), w1: +pct(1).toFixed(3), lo: +lo.toFixed(3), q50: +med.toFixed(3), guarded: res > lo ? +Math.log2(res / lo).toFixed(2) : 0, ...(this._exRejAlt || {}) };
    return res;
  }

  /** emissiveIntensity of the glow-sheet materials, written straight into the tracer's material texture
   *  (three-gpu-pathtracer MaterialsTexture: 47 RGBA texels per material, sample 2 .a = emissiveIntensity) */
  _writeGlow(k) {
    const mt = this.pt.material.materials, d = mt.image.data;
    for (const i of this._glowIdx) d[i * 188 + 11] = k;
    mt.needsUpdate = true;
  }
  _setGlow(k) { this._writeGlow(k); this._glowK = k; }

  /** live adapted EV of fx 'camera', read exactly from its 1x1 GPU state (the stats readback lags ~6 frames) */
  _readCamEV(camFX) {
    const fallback = Number(camFX.exposureEV) || 0;
    const tex = camFX.exposureTexture;
    if (!tex) return fallback;
    const r = this.ctx.renderer;
    if (!this._evRT) {
      this._evRT = new THREE.WebGLRenderTarget(1, 1, { type: THREE.FloatType, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
      this._evQuad = new FullScreenQuad(new THREE.ShaderMaterial({
        uniforms: { tExp: { value: null } },
        vertexShader: 'void main(){ gl_Position = vec4( position.xy, 0.0, 1.0 ); }',
        fragmentShader: 'uniform sampler2D tExp; void main(){ gl_FragColor = texelFetch( tExp, ivec2( 0 ), 0 ); }',   // r7 fix1: whole state (r ev, g smoothed meas, b meas)
        depthTest: false, depthWrite: false, blending: THREE.NoBlending,
      }));
    }
    this._evQuad.material.uniforms.tExp.value = tex;
    const prev = r.getRenderTarget(), prevTM = r.toneMapping;
    r.toneMapping = THREE.NoToneMapping;
    r.setRenderTarget(this._evRT); this._evQuad.render(r);
    const px = new Float32Array(4);
    r.readRenderTargetPixels(this._evRT, 0, 0, 1, 1, px);
    r.setRenderTarget(prev); r.toneMapping = prevTM;
    const ev = px[0];
    this.camEVReadback = +fallback.toFixed(3);
    // r7 fix1 (P4b): the live meter's smoothed log2 average of ITS frame (state g), the key the photo follows (_keyMeter)
    this.camMeas = px[3] > 0.5 && Number.isFinite(px[1]) && Math.abs(px[1]) < 40 ? px[1] : NaN;
    return Number.isFinite(ev) && Math.abs(ev) < 8 ? ev : fallback;
  }

  // ------------------------------------------------------------------------------------------ display
  _setupDisplay() {
    const r = this.ctx.renderer;
    const { x: w, y: h } = this.size;
    if (!this.composer) {
      const rt = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, depthBuffer: false });
      const comp = new EffectComposer(r, rt);
      comp.setPixelRatio(1);
      this.srcPass = new ShaderPass(SourceShader, null);
      comp.addPass(this.srcPass);
      const post = this.api.post;
      if (post && post.bloom) {
        this.bloom = new UnrealBloomPass(new THREE.Vector2(w, h), 0.2, 0.55, 0.9);
        // r6 fix1: per-pixel bloom INPUT clamp like the live post (post.js uBloomClamp), set in _display in session units
        const hp = this.bloom.materialHighPassFilter;
        hp.uniforms.uBloomClamp = { value: 1e9 };
        hp.uniforms.uSub = { value: 0 };
        // r7: uSub = 1 -> pass only the energy above the threshold (texel x max(L - T, 0) / L), see opt.bloom
        hp.fragmentShader = 'uniform float uBloomClamp, uSub;\n' + hp.fragmentShader.replace(
          'vec4 texel = texture2D( tDiffuse, vUv );',
          'vec4 texel = texture2D( tDiffuse, vUv );\n\t\t\ttexel.rgb *= min( 1.0, uBloomClamp / max( luminance( texel.rgb ), 1e-4 ) );').replace(
          'gl_FragColor = mix( outputColor, texel, alpha );',
          'gl_FragColor = uSub > 0.5 ? vec4( texel.rgb * ( max( v - luminosityThreshold, 0.0 ) / max( v, 1e-4 ) ), 1.0 ) : mix( outputColor, texel, alpha );');
        if (!hp.fragmentShader.includes('uSub > 0.5')) throw new Error('[photomode] bloom high-pass anchor not found');
        hp.needsUpdate = true;
        comp.addPass(this.bloom);
      }
      // r7 (P1 / P4): camera AE x 2^(ev + camEV) AFTER the bloom + the live film halation, the live camera's own pass
      // (preGrade slot there); its 1 x 1 exposure state texture carries ev + camEV here. Identity in the 'old' chain.
      try {
        this.expTex = new THREE.DataTexture(new Float32Array([0, 0, 0, 1]), 1, 1, THREE.RGBAFormat, THREE.FloatType);
        this.expTex.minFilter = this.expTex.magFilter = THREE.NearestFilter; this.expTex.needsUpdate = true;
        this.expPass = new ExposureHalationPass();
        this.expPass.expTexture = this.expTex;
        comp.addPass(this.expPass);
      } catch (e) { console.warn('[photomode] exposure / halation pass', e); this.expPass = null; }
      if (post && post.grade) {
        const g = post.grade.material;
        this.grade = new ShaderPass({ uniforms: THREE.UniformsUtils.clone(g.uniforms), vertexShader: g.vertexShader, fragmentShader: g.fragmentShader });
        comp.addPass(this.grade);
      }
      comp.addPass(new OutputPass());
      this.composer = comp;
      this.denoiser = new Denoiser(r);
    }
    // fx 'camera' film finish (print LUT blend of the frozen time of day + lateral CA), recreated per session
    const camFX = this.ctx.fx?.get?.('camera');
    if (this.finish) { this.composer.removePass(this.finish); this.finish.dispose?.(); this.finish = null; }
    if (camFX && typeof camFX.createFinishPass === 'function' && !camFX.stats?.().bypass) {
      try { this.finish = camFX.createFinishPass(); this.composer.addPass(this.finish); } catch (e) { console.warn('[photomode] camera finish pass', e); this.finish = null; }
    }
    this.composer.setSize(w, h);
    this.finish?.setSize?.(w, h);
    this.denoiser.setSize(w, h);
    this._dnAt = -1;
  }

  /** exposure multiplier on top of renderer.toneMappingExposure (applied by the OutputPass, like real time) */
  /** r7 s3 parity 11-09 ?pmpondpin: live koi (matrices + swim attribute) and floating leaves -> their pinned state at uTime; returns the restore */
  _pondPin() {
    const ctx = this.ctx, T = ctx.env.uniforms.uTime.value; let koi = null, lv = null;
    ctx.scene.traverse((o) => { if (!o.isInstancedMesh) return; if (!koi && o.name === 'koi' && o.userData.koiPinned) koi = o; if (!lv && o.name === 'pond-leaves' && o.userData.leavesPinned) lv = o; });
    const undo = [], st = { T };
    if (koi) {
      const P = koi.userData.koiPinned(T), A = koi.geometry.attributes.aI0, km = koi.instanceMatrix.array.slice(), ka = A ? A.array.slice() : null;
      koi.instanceMatrix.array.set(P.matrices.subarray(0, km.length)); koi.instanceMatrix.needsUpdate = true;
      if (A) { A.array.set(P.aI0.subarray(0, A.array.length)); A.needsUpdate = true; }
      undo.push(() => { koi.instanceMatrix.array.set(km); koi.instanceMatrix.needsUpdate = true; if (A) { A.array.set(ka); A.needsUpdate = true; } });
      st.koi = { steps: P.steps, ms: P.ms };
    }
    if (lv) {
      const P = lv.userData.leavesPinned(T), lm = lv.instanceMatrix.array.slice();
      lv.instanceMatrix.array.set(P.matrices.subarray(0, lm.length)); lv.instanceMatrix.needsUpdate = true;
      undo.push(() => { lv.instanceMatrix.array.set(lm); lv.instanceMatrix.needsUpdate = true; });
      st.leaves = { steps: P.steps, ms: P.ms };
    }
    this.pondPinStats = st;
    return () => { for (const u of undo) u(); };
  }
  _gain() {
    return Math.pow(this.exComp, this.opt.autoEx) * Math.pow(2, this.opt.ev + this.camEV + this._kEV());
  }
  /** r7 fix1 (P4b): key-parity EV of the 照片 (0 in the film: video/pt.js hands over videoSrc and keeps its exposure plan) */
  _kEV() { return this.videoSrc ? (this._filmKey ? this.keyEV || 0 : 0) : (this.keyEV || 0); }
  /**
   * r7 fix1 (P4b) KEY PARITY. The live camera meters ITS frame (fx 'camera' AutoExposure: centre-weighted log2 average with
   * highlight rejection, on the HDR before media / bloom / AE) and the photo copied the resulting EV, but the photo's own frame
   * is keyed by the 25th-percentile surface match (_matchRatio): measured 0.15-0.3 EV under the live frame's key at every photo
   * pose (westCourt, overview, pondClient, hallInterior, hallFront, client_cam0_14: means 3-5 levels under RT, mid-tones too;
   * the live bloom adds < 1 level there, so it is not glare). The same meter class now reads the traced frame as displayed
   * (srcPass output = radiance x exComp + mist / haze, live units, before bloom / AE) and the photo follows the live key with
   * the live AE's own compensation: keyEV = keyK x d x (d > 0 ? compUp : compDown), d = meas_live - meas_photo (EV), clamped
   * to +-0.5. A uniform exposure change: no veil, local contrast grows with it. Returns the EV (0 when undetermined).
   */
  _keyMeter() {
    this._keyInfo = null;
    const camFX = this.ctx.fx?.get?.('camera');
    if (!(this.opt.keyK > 0) || !this._liveChain() || !Number.isFinite(this.camMeas) || !camFX || !this.srcPass) return 0;
    const r = this.ctx.renderer;
    const w = Math.max(16, this.size.x >> 1), h = Math.max(16, this.size.y >> 1);
    if (!this._keyRT || this._keyRT.width !== w || this._keyRT.height !== h) {
      this._keyRT?.dispose(); this._keyAE?.dispose();
      this._keyRT = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, depthBuffer: false });
      this._keyAE = new AutoExposure(); this._keyAE.setSize(w, h);
      this._keyBlit = this._keyBlit || new Blitter();
    }
    if (!this._keyQuad) this._keyQuad = new FullScreenQuad(this.srcPass.material);
    else if (this._keyQuad.material !== this.srcPass.material) this._keyQuad.material = this.srcPass.material;
    const st = camFX.stats?.() || {}, cfg = camFX.cfg || {};
    const prev = r.getRenderTarget(), prevTM = r.toneMapping;
    let meas = NaN;
    try {
      r.toneMapping = THREE.NoToneMapping;
      r.setRenderTarget(this._keyRT); this._keyQuad.render(r);
      // snap 3x: the first pass has no reference for the highlight rejection (state invalid -> ref -2), then its own average
      const p = { dt: 1, snap: true, key: st.key ?? -3.7, baseEV: Math.log2(Math.max(1e-4, r.toneMappingExposure)), enabled: true, compUp: st.compUp ?? 0.75, compDown: cfg.compDown ?? 0.33, evMin: cfg.evMin ?? 1.5, evMax: cfg.evMax ?? 1.5, tauFast: 0.5, tauSlow: 1.3, bias: 0 };
      for (let i = 0; i < 3; i++) this._keyAE.update(r, this._keyBlit, this._keyRT.texture, p);
      meas = this._read1x1(this._keyAE.texture)[1];
    } finally { r.setRenderTarget(prev); r.toneMapping = prevTM; }
    if (!Number.isFinite(meas)) return 0;
    const d = this.camMeas - meas, up = st.compUp ?? 0.75, down = cfg.compDown ?? 0.33;
    const ev = THREE.MathUtils.clamp(this.opt.keyK * d * (d > 0 ? up : down), -0.5, 0.5);
    this._keyInfo = { live: +this.camMeas.toFixed(3), photo: +meas.toFixed(3), d: +d.toFixed(3), ev: +ev.toFixed(3), k: this.opt.keyK, spp: this.samples };
    return ev;
  }
  /**
   * r7 fix1b (P4b) DISPLAY KEY (default; ?pmkey=ae = the AE-meter key above, ?pmkey=0 = off). The exComp match keys the photo
   * on its 25th-percentile surfaces (the lit ones: true occlusion darkens the rest), so the typical traced surface sits under
   * the live view: display means 3-5 levels under RT at every photo pose, a near-uniform +0.16..0.19 EV (westCourt, overview,
   * pondClient, hallInterior, hallFront, client_cam0_14; hill / d07 +0.08..0.09; inverse-AgX fit, p99 then = RT). The comp
   * itself moves ~0.1 EV from run to run, so no constant holds 2 levels. Closed loop instead: the live frame AS DISPLAYED
   * (canvas: bloom, AE, grade, LUT, AgX) is sampled when the photo starts, the photo as displayed (same canvas, same finish
   * chain) at 16 / 64 / 256 spp, and the EV that brings the photo's display mean to the live one is solved through the AgX
   * curve (8-bit histograms, display -> log2 exposure -> shifted -> display). One uniform gain in the AE slot: contrast and
   * the white point stay, local contrast grows with it. RAISE ONLY (0 .. +0.5 EV): the lit-surface match is the floor (a
   * photo brighter than live keeps its round-6 exposure). Films: 0 (their exposure plan; the approved 书案 is +0.2 EV OVER
   * RT and must not change). stats().exposure.key = { mode, live, photo, d, ev, spp }.
   */
  _keyDisp() {
    let L = this._liveDisp;
    if (!L || !this._liveChain()) { this._keyInfo = { mode: 'disp', live: null, ev: +(this.keyEV || 0).toFixed(3) }; return this.keyEV || 0; }
    let P = this._canvasSample();
    if (!P || P.n < 1000) return this.keyEV || 0;
    // r7 s2 fix1 (?pmkeymask=cor): both display samples without the corridor-volume pixels (camera inside the corridor only)
    let mk = null;
    if (this.opt.keyMask) {
      try {
        const M = this._corKeyMask();
        if (M && M.frac > 0.01) { const a = this._maskSample(L, M), b = this._maskSample(P, M); if (a && b) { L = a; P = b; mk = +M.frac.toFixed(3); } }
      } catch (e) { console.warn('[photomode] key mask', e); }
    }
    if (!this._agxT) {
      const N = 4096, sig = (x) => { const x2 = x * x, x4 = x2 * x2; return 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232; };
      const ys = new Float64Array(N + 1), g = new Float64Array(N + 1);
      for (let i = 0; i <= N; i++) {
        ys[i] = sig(i / N);
        const l = Math.pow(Math.max(0, ys[i]), 2.2);
        g[i] = 255 * (l <= 0.0031308 ? 12.92 * l : 1.055 * Math.pow(Math.min(1, l), 1 / 2.4) - 0.055);
      }
      const x0 = new Float64Array(256);
      for (let v = 0; v < 256; v++) {
        const s = v / 255, lin = s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4), t = Math.pow(lin, 1 / 2.2);
        let lo = 0, hi = N;
        while (hi - lo > 1) { const m = (lo + hi) >> 1; if (ys[m] < t) lo = m; else hi = m; }
        x0[v] = (lo + (ys[hi] > ys[lo] ? (t - ys[lo]) / (ys[hi] - ys[lo]) : 0)) / N;
      }
      this._agxT = { N, g, x0 };
    }
    const T = this._agxT, W = [0.2126, 0.7152, 0.0722];
    const at = (x) => { const u = Math.min(1, Math.max(0, x)) * T.N, i = Math.min(T.N - 1, Math.floor(u)), f = u - i; return T.g[i] + (T.g[i + 1] - T.g[i]) * f; };
    const mean = (d) => {             // display mean luma of the photo with d EV more exposure (AgX log range 16.5 EV)
      let s = 0;
      for (let c = 0; c < 3; c++) { const h = P.hist[c]; let a = 0; for (let v = 0; v < 256; v++) if (h[v]) a += h[v] * at(T.x0[v] + d / 16.5); s += W[c] * a; }
      return s / P.n;
    };
    let d;
    if (this.opt.keyStat === 'median' && Number.isFinite(L.median) && Number.isFinite(P.median)) {
      // r7 s2 (L-key-1 A/B, ?pmkeystat=median): match the display MEDIAN luma instead of the mean (the dark covered corridor / deep
      // shade pulls the mean and the key then raises the open garden over RT); the AgX shift is monotonic -> d from the medians
      const x = (v) => { const c = Math.min(255, Math.max(0, v)), i = Math.floor(c), f = c - i; return T.x0[i] + ((T.x0[Math.min(255, i + 1)] ?? T.x0[i]) - T.x0[i]) * f; };
      d = THREE.MathUtils.clamp(16.5 * (x(L.median) - x(P.median)), -1, 1);
    } else {
      const m0 = mean(0), want = m0 + (L.mean - P.mean);   // the curve's own round trip cancels
      let lo = -1, hi = 1;
      for (let i = 0; i < 22; i++) { const m = (lo + hi) / 2; if (mean(m) < want) lo = m; else hi = m; }
      d = (lo + hi) / 2;
    }
    const ev = THREE.MathUtils.clamp((this.keyEV || 0) + this.opt.keyK * d, 0, 0.5);
    this._keyInfo = { mode: 'disp', stat: this.opt.keyStat, mask: mk, live: +L.mean.toFixed(2), photo: +P.mean.toFixed(2), liveMed: +(L.median ?? NaN).toFixed(1), photoMed: +(P.median ?? NaN).toFixed(1), d: +d.toFixed(3), ev: +ev.toFixed(3), k: this.opt.keyK, spp: this.samples };
    return ev;
  }
  /**
   * r7 fix2 (P4b films) FILM DISPLAY KEY. Films are keyed like the photo was before the display key: video/pt.js's exposure
   * plan is the 25th-percentile surface match per pose, which leaves the typical traced surface under the live view (corMaple
   * film 74.9 vs RT 77.9, moongate 71.7 vs 74.9; the approved 书案 film sits ~0.2 EV OVER RT). On the shot's first displayed
   * film frame the photo's closed loop runs on the canvas: the live frame of that same engine step as displayed (sampled by
   * the post.render wrap armed at the headless enter) vs the traced frame as displayed, the AgX-inverse EV between their
   * display means, raise-only (0..+0.5 EV), two passes (re-displayed in place, so frame 0 already carries it). The EV then
   * holds for the whole shot (no pumping: lighting changes inside the shot stay the exposure plan's job). A shot whose traced
   * frame is already at or over the live one (the 书案) keeps 0 = unchanged. stats().exposure.filmKey.
   */
  _filmKeyCheck(force) {
    if (!this._liveDisp) return;                       // no live frame sampled yet: try again on the next displayed frame
    this._inFilmKey = true;
    try {
      for (let it = 0; it < 2; it++) {
        const ev = this._keyDisp();
        const moved = Math.abs(ev - (this.keyEV || 0)) > 1e-3;
        this.keyEV = ev;
        if (!moved) break;
        this._updateFF();
        this._display(force);                           // re-display frame 0 with the key (guarded: no recursion into here)
      }
      this._filmKeyInfo = this._keyInfo ? { ...this._keyInfo, ev: +(this.keyEV || 0).toFixed(3) } : null;
      console.info('[photomode] film key ' + JSON.stringify(this._filmKeyInfo));
    } catch (e) { console.warn('[photomode] film key', e); this.keyEV = 0; }
    finally { this._inFilmKey = false; this._filmKey = 'done'; this._unarmLiveDisp(); }
  }
  /** r7 fix1b: sample the live frame as displayed: now when the drawing buffer is preserved (shot pages), and on the next live
   *  post.render (same task as the draw) otherwise; disarmed at the suspension / exit */
  _armLiveDisp() {
    const r = this.ctx.renderer, post = this.api.post;
    if (r.getContext().getContextAttributes?.()?.preserveDrawingBuffer) this._liveDisp = this._canvasSample();
    if (!post || typeof post.render !== 'function' || this._liveWrap) return;
    const orig = post.render, self = this;
    const wrap = function (...a) {
      const res = orig.apply(this, a);
      try { const s = self._canvasSample(); if (s && s.n >= 1000) self._liveDisp = s; } catch (e) { console.warn('[photomode] live display', e); }
      self._unarmLiveDisp();
      return res;
    };
    this._liveWrap = { orig, wrap, own: Object.prototype.hasOwnProperty.call(post, 'render') };
    post.render = wrap;
  }
  _unarmLiveDisp() {
    const w = this._liveWrap, post = this.api.post;
    if (!w) return;
    this._liveWrap = null;
    if (post && post.render === w.wrap) { if (w.own) post.render = w.orig; else delete post.render; }
  }
  /** r7 fix1b: 8-bit RGB histograms + mean luma of the canvas (default framebuffer) on a 256-px-wide linear blit; rows that
   *  are black (letterbox: max luma < 4, the verifier's band) are left out */
  _canvasSample() {
    const r = this.ctx.renderer, gl = r.getContext();
    if (typeof WebGL2RenderingContext === 'undefined' || !(gl instanceof WebGL2RenderingContext)) return null;
    if (gl.getContextAttributes?.()?.antialias) return null;            // a multisampled default framebuffer cannot be scaled
    const W = gl.drawingBufferWidth, H = gl.drawingBufferHeight;
    if (!(W > 0 && H > 0)) return null;
    const w = 256, h = Math.max(8, Math.round(256 * H / W));
    let S = this._dispS;
    const prevR = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING), prevD = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING);
    const prevRB = gl.getParameter(gl.RENDERBUFFER_BINDING), sc = gl.isEnabled(gl.SCISSOR_TEST);
    try {
      if (!S || S.w !== w || S.h !== h) {
        if (S) { gl.deleteFramebuffer(S.fb); gl.deleteRenderbuffer(S.rb); }
        const rb = gl.createRenderbuffer();
        gl.bindRenderbuffer(gl.RENDERBUFFER, rb); gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, w, h);
        const fb = gl.createFramebuffer();
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, fb); gl.framebufferRenderbuffer(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, rb);
        S = this._dispS = { w, h, fb, rb, px: new Uint8Array(w * h * 4) };
      }
      if (sc) gl.disable(gl.SCISSOR_TEST);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, S.fb);
      gl.blitFramebuffer(0, 0, W, H, 0, 0, w, h, gl.COLOR_BUFFER_BIT, gl.LINEAR);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, S.fb);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, S.px);
    } finally {
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, prevR); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, prevD);
      gl.bindRenderbuffer(gl.RENDERBUFFER, prevRB);
      if (sc) gl.enable(gl.SCISSOR_TEST);
    }
    const px = S.px, hist = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)], lh = new Uint32Array(256);
    let n = 0, sum = 0, y0 = -1, y1 = -1;
    const keep = new Uint8Array(h);
    for (let y = 0; y < h; y++) {
      let mx = 0;
      for (let x = 0; x < w; x++) { const i = (y * w + x) * 4, l = 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2]; if (l > mx) mx = l; }
      if (mx < 4) continue;
      keep[y] = 1; if (y0 < 0) y0 = y; y1 = y;
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        hist[0][px[i]]++; hist[1][px[i + 1]]++; hist[2][px[i + 2]]++;
        const l = 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2];
        sum += l; n++; lh[Math.min(255, Math.round(l))]++;
      }
    }
    // r7 s2 (L-key-1): + the luma histogram (median key stat)
    let med = 0;
    if (n) { let a = 0; const half = n / 2; for (let v = 0; v < 256; v++) { const c = lh[v]; if (a + c >= half) { med = v - 0.5 + (half - a) / Math.max(1, c); break; } a += c; } }
    return { hist, n, mean: n ? sum / n : 0, w, h, lh, median: med, px: px.slice(), keep, rows: [y0, y1] };
  }
  /** r7 s2 fix1 (?pmkeymask=cor): the corridor volume (trimmed axis, within the drip line, floor .. +3 m) on the exposure grid of the
   *  traced frame (first-hit distance AOV -> world point); null when off, without corridor or when the camera is not inside it */
  _corKeyMask() {
    const c = this.lightData?.cor;
    if (!this.opt.keyMask || !c || !c.segs?.length) return null;
    const segs = c.segs, n = segs.length, fy = c.floorY;
    const dist = (x, z) => {
      let d = 1e4;
      for (let i = 0; i < n; i++) {
        const [ax, az, bx, bz] = segs[i], abx = bx - ax, abz = bz - az, qx = x - ax, qz = z - az;
        let t = (qx * abx + qz * abz) / Math.max(abx * abx + abz * abz, 1e-9);
        if ((i === 0 && t < 0) || (i === n - 1 && t > 1)) continue;
        t = Math.min(1, Math.max(0, t)); d = Math.min(d, Math.hypot(qx - abx * t, qz - abz * t));
      }
      return d;
    };
    const cam = this.cam; cam.updateMatrixWorld();
    const cp = new THREE.Vector3().setFromMatrixPosition(cam.matrixWorld);
    if (!(dist(cp.x, cp.z) <= 1.0 && cp.y > fy && cp.y < fy + 2.6)) return null;
    const T = this.pt?._primaryTarget?.textures; if (!T || !T[3]) return null;
    const aux = this._grid(T[3], this.size.x, this.size.y, true);
    const gw = 320, gh = Math.max(1, Math.round(320 * this.size.y / this.size.x));
    const m = new Uint8Array(gw * gh), v = new THREE.Vector3();
    let k = 0;
    for (let j = 0; j < gh; j++) for (let i = 0; i < gw; i++) {
      const o = j * gw + i, z = aux[o * 4];
      if (!(z > 0 && z < 60)) continue;
      v.set(((i + 0.5) / gw) * 2 - 1, ((j + 0.5) / gh) * 2 - 1, 0.5).unproject(cam).sub(cp).normalize().multiplyScalar(z).add(cp);
      if (v.y > fy - 0.1 && v.y < fy + 3.0 && dist(v.x, v.z) <= c.drip + 0.1) { m[o] = 1; k++; }
    }
    return { gw, gh, m, frac: k / (gw * gh) };
  }
  /** r7 s2 fix1: a _canvasSample without the pixels under mask M (grid -> sample rows kept: the letterbox band = the traced frame) */
  _maskSample(S, M) {
    if (!S || !S.px || !S.keep || S.rows[0] < 0) return null;
    const { w, px, keep } = S;
    // the traced frame = the whole canvas (same aspect: letterbox bars, if any, drawn over it) or the kept band (bars outside it)
    const full = Math.abs(w / S.h - this.size.x / this.size.y) < 0.02 * (this.size.x / this.size.y);
    const y0 = full ? 0 : S.rows[0], y1 = full ? S.h - 1 : S.rows[1], span = y1 - y0 + 1;
    const hist = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)], lh = new Uint32Array(256);
    let n = 0, sum = 0;
    for (let y = y0; y <= y1; y++) {
      if (!keep[y]) continue;
      const gj = Math.min(M.gh - 1, Math.floor(((y - y0 + 0.5) / span) * M.gh));
      for (let x = 0; x < w; x++) {
        if (M.m[gj * M.gw + Math.min(M.gw - 1, Math.floor(((x + 0.5) / w) * M.gw))]) continue;
        const i = (y * w + x) * 4;
        hist[0][px[i]]++; hist[1][px[i + 1]]++; hist[2][px[i + 2]]++;
        const l = 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2];
        sum += l; n++; lh[Math.min(255, Math.round(l))]++;
      }
    }
    if (n < 1500 || n < 0.15 * S.n) return null;
    let med = 0;
    { let a = 0; const half = n / 2; for (let v = 0; v < 256; v++) { const c = lh[v]; if (a + c >= half) { med = v - 0.5 + (half - a) / Math.max(1, c); break; } a += c; } }
    return { hist, n, mean: sum / n, w, h: S.h, lh, median: med };
  }
  /** one RGBA float texel of a 1 x 1 texture (exposure states) */
  _read1x1(tex) {
    const r = this.ctx.renderer;
    if (!this._evRT || !this._evQuad) return new Float32Array([NaN, NaN, NaN, 0]);   // created by _readCamEV (photo start)
    this._evQuad.material.uniforms.tExp.value = tex;
    const prev = r.getRenderTarget(), prevTM = r.toneMapping;
    r.toneMapping = THREE.NoToneMapping;
    r.setRenderTarget(this._evRT); this._evQuad.render(r);
    const px = new Float32Array(4);
    r.readRenderTargetPixels(this._evRT, 0, 0, 1, 1, px);
    r.setRenderTarget(prev); r.toneMapping = prevTM;
    return px;
  }
  /** r7: true when the camera AE (2^(ev + camEV)) is applied after the bloom by expPass (the live order) */
  _liveChain() { return this.opt.bloom !== 'old' && !!this.expPass; }

  _display(force) {
    const post = this.api.post;
    const T = this.pt._primaryTarget.textures;
    let src = T[0];
    // r6 video: video/pt.js hands over the temporally accumulated (and already denoised) radiance of the film frame
    if (this.videoSrc) src = this.videoSrc;
    else if (this.denoise && this.samples > 0) {
      // re-filter when the image changed enough (every frame early on, then every ~5% more samples)
      if (force || this._dnAt < 0 || this.samples >= this._dnAt * 1.05 + 1) {
        this._dnTex = this.denoiser.run({ color: T[0], albedo: T[1], normal: T[2], aux: T[3] }, this.samples);
        this._dnAt = this.samples;
      }
      src = this._dnTex;
      // r7 s3 W2 (photomode/water.js, ?pmdnwater=1|2): pixels whose first hit is the pond surface show the accumulated radiance
      // (2: + a 3 x 3 water-only bilateral): the a-trous guides (one albedo / normal on the flat water) smeared the mirror image
      if (this.opt.water.dn > 0) {
        try {
          if (this._pondMesh === undefined) this._pondMesh = findPond(this.ctx.scene);
          const WY = this.ctx.water?.optics?.waterY;
          if (this._pondMesh && WY !== undefined) {
            if (!this._waterBy) this._waterBy = new WaterBypass(this.ctx.renderer);
            src = this._waterBy.run({ raw: T[0], dn: src, aux: T[3], cam: this.cam, w: this.size.x, h: this.size.y, pond: this._pondMesh, waterY: WY, mode: this.opt.water.dn });
          }
        } catch (e) { console.warn('[photomode] water bypass', e); this.opt.water.dn = 0; }
      }
    }
    this.srcPass.uniforms.tSrc.value = src;
    // r7 fix1 (P4b): photo key parity, re-metered on the source as it is displayed now (srcPass uniforms below)
    const keyDue = this._keyDue && !this.videoSrc;
    this._keyDue = false;
    this._updateFF();   // r7 (P2): the clamp follows the exposure match (re-metered at 4 / 16 / 64 / 256 spp, film plan per frame)
    const live = this._liveChain(), evK = Math.pow(2, this.opt.ev + this.camEV + this._kEV());
    this.srcPass.uniforms.uGain.value = live ? this._gain() / evK : this._gain();
    // r5: live rain atmosphere (mist bank, wisps, far veil haze) from this camera; once per photo, every frame in the video
    let hz = null;
    if (this.opt.haze) {
      // r7 s3 W7 / W8 (?pmhazeaov=1, photos): once the frame has >= 16 samples the overlay is depth-tested against the traced
      // first-hit distance (aux.x) instead of its raster prepass of the live scene
      const aov = this.opt.hazeAov && !this.videoSrc && this.samples >= 16 ? { tex: T[3], gen: this.samples >= 64 ? 2 : 1 } : null;
      try { hz = (this.haze || (this.haze = new HazeOverlay(this.ctx))).render(this.cam, this.size.x, this.size.y, this.headless, aov); }
      catch (e) { console.warn('[photomode] haze', e); hz = null; this.opt.haze = false; }
    }
    this.srcPass.uniforms.tHaze.value = hz; this.srcPass.uniforms.uHazeOn.value = hz ? 1 : 0;
    // stats only (256 synchronous 1 x 1 readbacks): r6 (11.9) not before the GPU has digested the scene upload (the first
    // readback waited 22.6 s for it, ?pmtrace=1 probe chk/lk3_hallFront.json) -> after _checkGL's fence has signalled
    if (hz && !this._hazeM && !this.headless && this._glChecked) { try { this._hazeM = this.haze.measure(); } catch { this._hazeM = {}; } }
    this.srcPass.uniforms.uHazeK.value = live ? 1 : evK;
    this.srcPass.uniforms.tFog.value = (this.videoSrc && this.videoFog) || T[4];   // r6 video: the accumulated mist AOV
    this.srcPass.uniforms.uFogK.value = this.fogK;
    if (keyDue && this.opt.keyMode === 'ae') {
      try { this.keyEV = this._keyMeter(); } catch (e) { console.warn('[photomode] key meter', e); this.keyEV = 0; }
      this.srcPass.uniforms.uGain.value = live ? this._gain() / Math.pow(2, this.opt.ev + this.camEV + this._kEV()) : this._gain();
      this._updateFF();
    }
    // glare: the live bloom, a little weaker — traced speculars (portals, window paper, gold leaf) are far brighter
    // and sharper than the real-time ones and would bloom into halos
    // r6 fix1 (I5): srcPass has already applied gain = exComp x 2^(ev + camEV), while the live post blooms the scene-linear
    // frame BEFORE the camera AE (camEV) -> threshold and input clamp scale by 2^(ev + camEV) so the high-pass selects the
    // same surfaces as the live view (the film's camEV ~ +0.7 indoors put the 书案 poem paper over the old threshold = veil)
    if (this.bloom && post?.bloom) {
      const hpu = this.bloom.materialHighPassFilter.uniforms;
      this.bloom.enabled = this.opt.bloom !== 'off';
      if (live) {
        // r7: the live bloom in live units (input = radiance x exComp, before the AE), energy above the threshold only
        this.bloom.strength = post.bloom.strength * this.opt.bloomK; this.bloom.radius = post.bloom.radius;
        this.bloom.threshold = post.bloom.threshold;
        hpu.uBloomClamp.value = post.bloomClamp ?? 8;
        hpu.uSub.value = this.opt.bloomSub ? 1 : 0;
      } else {
        const kU = this.opt.bloomEV ? evK : 1;
        this.bloom.strength = post.bloom.strength * 0.6; this.bloom.radius = post.bloom.radius;
        this.bloom.threshold = post.bloom.threshold * 1.15 * kU;
        hpu.uBloomClamp.value = this.opt.bloomEV ? (post.bloomClamp ?? 8) * kU : 1e9;
        hpu.uSub.value = 0;
      }
    }
    if (this.expPass) {
      // r7: AE + halation like the live camera (camera.js beforeFrame: the film sees base exposure x adapted EV)
      const camFX = this.ctx.fx?.get?.('camera'), cfg = camFX?.cfg, hp = this.expPass.params;
      const ev = live ? this.opt.ev + this.camEV + this._kEV() : 0;
      if (this.expTex.image.data[0] !== ev) { this.expTex.image.data[0] = ev; this.expTex.needsUpdate = true; }
      hp.halation = !!(live && this.opt.hal && cfg && cfg.hal !== false && this.finish);
      hp.exposure = this.ctx.renderer.toneMappingExposure;
      if (cfg) { hp.thresh = cfg.halThresh ?? hp.thresh; hp.knee = cfg.halKnee ?? hp.knee; hp.strength = (cfg.halStrength ?? 0.1) + (cfg.halLamps ?? 0.08) * (this.ctx.env?.lamps ?? 0); }
    }
    if (this.grade && post?.grade) {
      const s = post.grade.uniforms, dst = this.grade.uniforms;
      // fx 'camera' softens the core grade where its print LUT takes over, in its beforePrepass hook, which does not
      // run while the real-time frame is suspended. Run that very hook on the live grade (post.update set it this
      // frame), copy, and restore the live values (a save / toDataURL between frames must not soften twice): the
      // photo grades exactly like the live view, whatever the camera FX does there (fix round: it no longer
      // softens saturation, which the previous hard-coded copy still did)
      const camFX = this.finish ? this.ctx.fx?.get?.('camera') : null;
      let saved = null;
      if (camFX && typeof camFX.beforePrepass === 'function') {
        saved = {};
        for (const k in s) if (k !== 'tDiffuse') { const v = s[k].value; saved[k] = v && v.clone ? v.clone() : v; }
        try { camFX.beforePrepass(this.ctx.renderer); } catch (e) { console.warn('[photomode] camera grade', e); }
      }
      for (const k in s) if (k !== 'tDiffuse' && dst[k]) { const v = s[k].value; if (v && v.copy) dst[k].value.copy(v); else dst[k].value = v; }
      if (saved) for (const k in saved) { const v = saved[k]; if (v && v.copy && s[k].value?.copy) s[k].value.copy(v); else s[k].value = v; }
      dst.uRes.value.set(this.size.x, this.size.y);
      if (this.opt.legacyGrade && saved) {
        for (const k in saved) if (dst[k]) { const v = saved[k]; if (v && v.copy) dst[k].value.copy(v); else dst[k].value = v; }
        if (camFX.cfg?.grade) { if (camFX.cfg.lut) { dst.uContrast.value = 1 + (dst.uContrast.value - 1) * 0.55; dst.uSat.value = 1 + (dst.uSat.value - 1) * 0.6; } dst.uVignette.value *= 0.9; }
        dst.uRes.value.set(this.size.x, this.size.y);
      }
    }
    const r = this.ctx.renderer;
    const prevTarget = r.getRenderTarget();
    this.composer.render(0);
    r.setRenderTarget(prevTarget);
    // r7 fix1b (P4b): DISPLAY key, measured on this very frame (same task: the drawing buffer is still valid); the new EV
    // shows from the next displayed frame on (the next check measures it: closed loop at 16 / 64 / 256 spp)
    if (keyDue && this.opt.keyMode === 'disp' && this.opt.keyK > 0) {
      try { this.keyEV = this._keyDisp(); } catch (e) { console.warn('[photomode] display key', e); }
      this._updateFF();
    }
    if (this.videoSrc && this._filmKey === 'arm' && !this._inFilmKey) this._filmKeyCheck(force);
    // r7: in-page A/B hook for capture tools (shots/r7/s1/glare/tools/ab.mjs): called after every displayed frame with
    // the session, never re-entered; a hook that re-displays variants must display the unchanged options last
    const hook = globalThis.__pmDisplayHook;
    if (typeof hook === 'function' && !this._inHook) {
      this._inHook = true;
      try { hook(this); } catch (e) { console.warn('[photomode] display hook', e); } finally { this._inHook = false; }
    }
  }

  // ------------------------------------------------------------------------------------------ real-time suspend
  // While the photo develops the real-time frame is frozen: the composer is skipped and every other
  // renderer.render call (other FX passes, module simulations: water ripples, GI probes, shadow maps ...) is
  // dropped, so the whole GPU goes to the tracer. Only photo mode's own frame (tiles, denoiser, display chain)
  // runs with the renderer unlocked (_own). Restored exactly on 返回.
  _suspend() {
    const post = this.api.post, r = this.ctx.renderer;
    this._unarmLiveDisp();
    if (post && typeof post.render === 'function' && !this._postRender) { this._postRender = post.render; post.render = () => {}; }
    if (this.opt.fxOff && !this._fxOff) this._fxOff = this._fxSwitchOff();
    if (!this._render) {
      const orig = r.render, self = this;
      this._render = orig;
      this._allowRender = false;
      r.render = function (s, c) { if (!self._allowRender) return; return orig.call(this, s, c); };
    }
  }
  _resume() {
    this._unarmLiveDisp();
    if (this._postRender) { this.api.post.render = this._postRender; this._postRender = null; }
    if (this._fxOff) { this._fxRestore(this._fxOff); this._fxOff = null; }
    if (this._render) { this.ctx.renderer.render = this._render; this._render = null; }
  }

  /**
   * fx 'ssr', 'temporal' and 'volumetric' off while the photo develops (SSR's engine request): their hooks then
   * return early (scene scans, matrix work, SSR capture state, TAA history) and their passes are disabled. The
   * volumetric instance has no switch: its composer pass is disabled and its afterFrame (periodic lamp-occlusion
   * re-captures: a clear that is not a renderer.render call would survive the suspension and blank a tile) is
   * parked. Everything is restored exactly on 返回 (SSR and TAA rebuild their history in a few frames).
   */
  _fxSwitchOff() {
    const fx = this.ctx.fx, saved = {};
    if (!fx?.get) return saved;
    for (const n of ['ssr', 'temporal']) {
      const f = fx.get(n);
      if (f && 'enabled' in f && f.enabled) { try { f.enabled = false; saved[n] = { f }; } catch (e) { console.warn('[photomode] fx off', n, e); } }
    }
    const vol = fx.get('volumetric');
    if (vol) {
      const passes = (this.api.post?.composer?.passes || []).filter((p) => p && p.enabled && ((p.constructor && p.constructor.name === 'VolumetricPass') || (p.mu && p.cu && 'lampSteps' in p)));
      const af = Object.prototype.hasOwnProperty.call(vol, 'afterFrame') ? vol.afterFrame : undefined;
      for (const p of passes) p.enabled = false;
      if (af) vol.afterFrame = () => {};
      saved.volumetric = { f: vol, passes, af };
    }
    return saved;
  }
  _fxRestore(saved) {
    for (const [n, s] of Object.entries(saved)) {
      try {
        if (n === 'volumetric') { for (const p of s.passes) p.enabled = true; if (s.af) s.f.afterFrame = s.af; }
        else s.f.enabled = true;
      } catch (e) { console.warn('[photomode] fx restore', n, e); }
    }
  }

  /** packed vertex attribute texture (usampler2DArray 'attributesArray', 2 layers RGBA32UI) */
  _attrTexture() {
    let at = this._attrTex;
    if (!at) {
      at = this._attrTex = new THREE.DataArrayTexture(new Uint32Array(8), 1, 1, 2);
      at.format = THREE.RGBAIntegerFormat; at.type = THREE.UnsignedIntType; at.internalFormat = 'RGBA32UI';
      at.minFilter = THREE.NearestFilter; at.magFilter = THREE.NearestFilter; at.generateMipmaps = false; at.unpackAlignment = 1;
      at.needsUpdate = true;
      this.pt.material.uniforms.attributesArray.value = at;
    }
    return at;
  }
  _clearAttr() { const at = this._attrTexture(); at.image = { data: new Uint32Array(8), width: 1, height: 1, depth: 2 }; at.dispose(); at.needsUpdate = true; }

  _freeSceneBuffers() {
    const mat = this.pt?.material;
    if (!mat || !this._uploaded) return;
    try {
      mat.bvh.dispose();
      this._clearAttr();
      mat.materialIndexAttribute.dispose();
      this._dropTexCPU(mat);
    } catch (e) { console.warn('[photomode] free', e); }
    this._uploaded = false;
  }

  /** r7 s3 parity (planner 11-04, diet fallback proof, leak/L1-L5): dispose() frees only the GL side; the CPU copies of the BVH /
   *  index / position / material-index textures (~2.2 GB at 36.8 M vertices) and the BVH's dereferenced index clone stayed
   *  reachable through the next build, so a chained build peaked at 11.9-13.0 GB of ArrayBuffers (fresh page 10.1 GB) against
   *  Chrome's ~13 GiB per page (PROGRESS.md LIMITS) -> the 60 % fallback on chained pages only (contact c1 / c2, deperf d1 / d3).
   *  updateFrom() allocates new arrays every build, so these copies are dead weight: replace them with 1x1 stand-ins. */
  _dropTexCPU(mat) {
    const b = mat.bvh, n = (t) => { const d = t?.image?.data; if (d && d.length > 4) t.image = { data: new d.constructor(4), width: 1, height: 1 }; };
    n(b.index); n(b.position); n(b.bvhBounds); n(b.bvhContents); n(mat.materialIndexAttribute);
    b._cachedIndexAttr = null;
  }

  /** GL_OUT_OF_MEMORY / context loss after the big uploads -> readable error instead of a black frame */
  /** true once checked. r6 (11.9): a synchronous getError right after the first tile waited for the GPU to finish the
   *  multi-GB scene upload (23 s main-thread block under load): fence first, read the errors once the fence has
   *  signalled (SYNC_STATUS is a non-blocking query). */
  _checkGL() {
    const gl = this.ctx.renderer.getContext();
    if (gl.isContextLost()) throw new Error('WebGL 上下文丢失（显存不足？）');
    if (gl.fenceSync) {
      if (!this._glFence) {
        this._glFence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0); gl.flush();
        if (this._glFence) { this._glFenceT = performance.now(); return false; }
      } else if (gl.getSyncParameter(this._glFence, gl.SYNC_STATUS) !== gl.SIGNALED && performance.now() - this._glFenceT < 120000) return false;
      if (this._glFence) { gl.deleteSync(this._glFence); this._glFence = null; }
    }
    let e, oom = false;
    for (let i = 0; i < 16 && (e = gl.getError()) !== gl.NO_ERROR; i++) if (e === gl.OUT_OF_MEMORY) oom = true;
    if (oom) throw new Error('显存不足：可尝试 ?pmtex=1024 降低纹理分辨率');
    return true;
  }

  _releaseGPU() {
    try {
      const mat = this.pt?.material;
      if (mat) {
        mat.bvh.dispose();
        this._clearAttr();
        mat.materialIndexAttribute.dispose();
        this._dropTexCPU(mat);
      }
      this.texArrays?.dispose(); this.texArrays = null;
      this.haze?.dispose();
      this._water?.tile?.dispose(); this._water = null; this._waterBy?.dispose(); this._waterBy = null;   // r7 s3 W1 / W2
      import('./foliage.js').then((F) => F.releaseFoliageCache()).catch(() => {});   // r5 proxy cache (CPU + capture buffers)
      this.envData?.envTex.dispose(); this.envData = null;
      this.pt?.setSize(1, 1);
      this.pt?._pmS?.setSize(1, 1); this.pt?._pmA?.setSize(1, 1);   // ptshader 42 per-sample targets
      this.composer?.setSize(1, 1); this.denoiser?.setSize(1, 1);
    } catch (e) { console.warn('[photomode] release', e); }
  }
}
