// photomode/ptshader.js — source patches for three-gpu-pathtracer's PhysicalPathTracingMaterial (v0.0.27).
// Applied once to the fragment shader string before the first compile. Every patch is anchored on an exact
// substring of the library source; a missing anchor throws (better than silently rendering wrong).
//
//  1. two texture arrays: 1024² 'textures' + 2048² 'pmTextures2' (index >= pmSplit) -> crisp large maps without
//     exceeding the 2 GB per-resource limit of D3D11 (ANGLE) with ~250 layers.
//  2. per-vertex material multipliers from the real-time capture (capture.js): vertex colour rgb = albedo tint
//     (alpha no longer touches opacity), colour.a = roughness multiplier, uv.z = metalness, uv.w = emission mask.
//  3. roughness clamped to [0.02, 1] (library materials use roughness factors > 1 on their ORM map).
//  4. point lights get a radius (sphere emitter, soft shadows: lantern 0.1 m, candle 1.5 cm).
//  5. directional light becomes a cone (angular radius pmSunAngle): soft hazy-sun / moon shadows.
//  6. analytic exponential HEIGHT FOG per ray segment (same formula, density and colour as core/fog.js):
//     noise-free, antialiased; only where the sky lights the air (rain-occlusion shelter map in a texture-array
//     layer: rooms, porches, pavilions stay clear). Its camera-path in-scatter also goes to AOV 4 so the display
//     can keep the live mist-to-surface ratio (session.js _matchRatio) without re-rendering.
//  7. firefly control: indirect emission and indirect next-event contributions are luminance-clamped.
//  8. NaN / Inf guard.   9. alpha test inside the BVH traversal.   10. shadow-ray early out for opaque materials.
//  11. AOVs for the denoiser (albedo, normal, distance + luminance moments).
//  12/13. next-event estimation: one shadow ray per vertex; lights picked by estimated irradiance (point I/d²,
//     area L·A·cos/d², directional E) and environment vs lights split by irradiance per shading point (the
//     library splits uniformly: with 26 lamps / portals the overcast sky got 1 shadow ray in 27); MIS weights of
//     BSDF-sampled hits on the environment / area lights use the same selection probabilities (16).
//  14. diffuse translucency lobe (window paper: energy split; leaves: back-lit transmission) around the BSDF.
//  14b. (r6 fix 2) leaf tints: transmitted-light colour, back-face albedo / roughness, tree-leaf gloss floor
//     (per-material data in unused material-texture fields, see the patch and materials.js leafTints).
//  15. shadow rays skip back faces of single-sided materials (the library had the test inverted).
//  17. thin lens with a focal plane (the library focuses on a sphere).
//  + lamp light single-scattered by mist / drizzle along camera rays (equi-angular sampling + shadow ray).
//  18. (r5) PACKED vertex attributes: 'attributesArray' becomes a usampler2DArray of 2 RGBA32UI layers (32 B / vertex,
//     convert.js) decoded by an overload of textureSampleBarycoord — every library call site picks it up unchanged.
//     One GL texture is capped at ~1.25 GB on ANGLE / D3D11 (measured): 4 x RGBA32F limited scenes to ~19.5 M vertices.
//  19. (r5) aerial perspective outside the garden walls, as the walls module's HAZE patch does in real time
//     (camera rays; counted as mist in AOV 4 so the display keeps it at the live brightness). r7: its constants are the live
//     ones (pmOutHazeP = ctx.registry.walls.haze, r5 art#3: start 40 m, rate 0.005, max 0.3); the tracer still had the
//     pre-art#3 22 m / 0.0062 / 0.82 = ~4-6x the live haze on the town (the overview's washed-white roofs).
//  21. (r7 P2) FIREFLY CLAMP BEFORE ACCUMULATION: everything a camera path gathers after its first opaque scatter
//     (BSDF hits of lights / sky, next-event estimation and emission at later vertices) is summed separately and its
//     luminance is clamped per sample to pmFFClamp (session.js: a few x the display white point in traced units, from
//     the exposure of this very frame). Directly visible emitters / sky and the direct light of the first surface
//     are never touched (night lamps keep their brightness); 0 = off.
//  22. (r7 P3) CALIBRATED LENS: the live depth of field (fx camera/dof.js) clamps the circle of confusion to
//     maxCocFull = 12 px at 1440 lines; a real thin lens does not, so the traced defocus of the background was 2-3x
//     the live one (书案 film). With pmDofCap > 0 each camera sample first traces its pinhole ray, takes the depth it
//     sees and scales its aperture sample so the CoC radius at that depth is <= pmDofCap px (at 1440 lines):
//     blur radius per depth = the live one; focus plane and focus pulls unchanged. 0 = the physical thin lens.
//     pmDofSide limits the cap to the near (1) or far (2) side of the focus plane (0 = both = the live lens).
//  24. (r7 P1) PORTALS OUT OF MIRRORS: the RectArea daylight portals in the hall openings are fill lights that stand in for
//     the sky through the opening. The library adds an area light's emission to every non-camera ray that hits it, so
//     the pond (roughness 0.035) mirrored the portal at the back of the hall as a white rectangle through the open door
//     (client 10, pondClient). Their NEE and BSDF-sampled hits now fade out at vertices with roughness < pmPortalMir
//     (x..y, default 0.06..0.12), TRANSMISSIVE surfaces only (water, glass: opaque low-roughness lacquer spots went dark
//     without the portal fill); ?pmportalmir=0 = old. Opaque surfaces are unchanged.
//  25. (r7 fix2: P1 lacquer sheen / P4a orange eave / P4c maple) FILL LIGHTS ARE A DIFFUSE LIFT: the hall fill panels and the
//     corridor upward panels (envlight.js buildLights) stand in for the live GI / probe assist, which only lifts the diffuse
//     shading. As full lights the lacquer / clear-coat wood showed their specular image (hallInterior side-table pale film,
//     the hanging finial's white V, pale lines along the eave beams' lower edges, verify2 abfill). A light tagged in slot
//     s2.a (envlight.js applyRadii, ?pmfilldiff) adds, in the NEE only, the DIFFUSE lobe (+ the translucency lobe of paper /
//     leaves) without MIS weight; a BSDF-sampled ray that hits it adds nothing (unbiased for the diffuse part, no specular,
//     clear-coat or sheen response). Untagged lights (lamps, portals, sun) are unchanged. Tag 2 (corridor panels, ?pmfillcover)
//     also limits the lift to COVERED points (roof / eave above them in the rain-occlusion map): the panels shone out through
//     the open sides onto the garden (the red maple outside the eave line was lit warm from below: right maple hue +3.7 deg).
// 26. (r7 s2, W1 client decision) GRADED NEUTRAL CORRIDOR FILL. The tag-2 corridor lift per shading point is
//     F = foot(p) x (A + B x grade), grade = smoothstep( 0, 1.5, 1.40 - dist( p.xz + 0.35 n.xz, trimmed corridor axis ) ): dim at the
//     eave drip line (A = the stage-1 flat 0.2 level), rising inward to the ceiling / deep lattice / the corridor past the bends
//     (B: up to ?pmcorfill = 1.3 by day; night A = 1, B = 0 = stage-1); foot = within 1.45 m of the axis, 0.5..1.1 m over the floor
//     ramp, under 3.1 m; the axis ends flat at the gable face and the roof end (no lift in the hall / desk / 水榭). The fill's diffuse
//     response is desaturated (mix( c, luma c, s ), ?pmcordesat 0.75 x day: the chestnut lacquer albedo turned any lift orange); sheets
//     / lamp shells capped at the stage-1 level (?pmcorsheet); the OPAQUE response is capped at that of albedo luminance
//     ?pmcorycap (.04 x day: the pale 望砖 strips, the day-time lantern silk, plaster and stone stay grey, not white). Selection weight of tag-2 lights x the position-only bound (cover x
//     foot x the grade's upper bound, pmCorGate per vertex): zero only where the lift is zero (unbiased), no NEE wasted on the
//     garden. Compiled in by ?pmcorgrade (corGradeOn); uniforms session._corUniforms; pmCorOn 0 = stage-1.
// 28. (r7 s2, surf request 17:45Z) per-hit moss coverage in pmAlphaReject (sentinel alphaTest 2^-12, threshold = layer-2 .w):
//     PM_MOSS_HIT = 1 tells materials.js / refine.js the hook exists (their ?pmmossv2=0 / ?pmmosshit=0 keep the 13-shell path).
// 29. (r7 s2, surf request 00:31Z) shadow rays skip non-shadow-casting alpha-class materials inside the traversal (?pmshadowskip=0 = old).
// 30. (r7 s2 fix1) W1: down-facing near-field cut of the corridor fill (pmCorK2.yzw: undersides 0.6-1.2 m over the panels) and the
//     pale floor (pmCorK3: bright opaque albedo gets exactly the stage-1 response); W3d opt-in v2 (pmCrown: crown depth limit, sun
//     option, diffuse-only MIS-1 transmitted samples). Defaults: session.js _corUniforms / opt.crown*.
//     fix1 resume: W3d leaf-colour gate pmCrown3 (opt-in only; default shader unchanged).
// 31. (r7 s2 cleanup, L1 / W3) understorey transport: env-NEE shadow rays from understorey receivers (ground / culms / plant leaves)
//     pass crossed bamboo / shrub / banana leaves with transmittance k each, inside the traversal; diffuse-only MIS-1 (see the patch).
//     Compiled with ?pmunderlift=<k> > 0 (underOn); classes + uniforms: session.js _underClasses / _underUniforms.
// 32. (r7 s3 M1) HALL-FILL GATE (?pmfilldiff=hallgate): tag-3 hall panels = diffuse lift on the main-hall side of the study screen
//     only, full-BSDF in the study (see the patch).
import { HALL } from '../../../layout.js';
import * as THREE_G42 from 'three';   // (42) pmEnvPackInstall
import { groundPtOn, PM_GROUND_GLSL } from './groundpt.js';   // (42) GROUND step 2 (parity)
// r7 s3 W11 hook (r7_s3_water, NOTES 11-03 18:50Z / 19:52Z): the per-hit shore band chunk, entirely under #ifdef PM_SHORE (session.js)
import { SHORE_HIT_GLSL } from './water.js';
import { MOSS_DETILE_HELPERS, MOSS_DETILE_GLSL, mossDetileOn } from './mossdetile.js';   // r7 s3 parity #11 (patch 39)
// r7 s3 M4 (r7_s3_deperf): per-hit GRIME de-perfection (patch 35)
import { PM_GRIME_GLSL, PM_GRIME_HELPERS, PM_WALL_GLSL, PM_EDGE_GLSL, PM_EDGE_HELPERS } from './deperfpt.js';
// 34. (r7 s3, hooks for r7_s3_water) W7 ?pmfogind: compiled only with the param in the URL - fog in-scatter of patch 6 on indirect
//     segments x pmFogInd (session.js uniform; 0 = attenuate-only off the camera / transmissive segments). W11: water.js SHORE_HIT_GLSL
//     right before the main loop's bsdfSample (+ its uniforms), all inside #ifdef PM_SHORE (only ?pmwater pages define it).
// 35. (r7 s3 M4) PER-HIT GRIME (photomode/deperfpt.js): run-off streaks, splash band, ORM cavity dirt, moss in cavities, ledge dust
//     (?pmdpgrime) and leaf litter (?pmdplitter) on materials materials.js flags, right after getSurfaceRecord; compiled only with them.
//     ?pmdpwall: the garden plaster's own weathering (walls module patchPlaster: run-off lanes, lip, mottling, repairs) per hit.
//     pm29: + the plaster's fine run-off curtain (ratio to the capture's mean), litter leaves get RT's soaked-stone darkening.
// 36. (r7 s3 deperf, parity #15, CLIENT OPT-IN) ?pmhalosh=<k>: lamp halos keep k of the mist in-scatter under shelter (built-in .1).
//     pm31: deperf litter v4 - the leaves in the open darker (x .48) with ~half the chroma (d3 leaf masks vs RT).
// 37. (r7 s3 deperf #8, ?pmdpedge, compile-time, DEFAULT OFF) per-hit EDGE (deperfpt.js PM_EDGE_GLSL: bevel, worn arris, chips, handled
//     band, concave crease dirt) on stand-ins materials.js flags (iridescenceIor in [2, 2.5), emissiveIntensity 0); their translucency /
//     metalness halves carry the crease distances (convert.js edgePack), so the program forces pmTrans 0 and metalness 0 on them.
//     materials.js flags only when this page's program has the patch (dpEdgeCompiled) and the capture drops EDGE (?pmdpcap). pm32.
// 38. (r7 s3 deperf, parity #2 g_hillSW wet treads, planner-approved; compile-time ?pmdpwetn / ?pmdpwetenv, DEFAULT OFF) on hits of the
//     wet-top stand-ins (materials.js wetEncode: convert.js paveWetOf materials; iridescenceThicknessMaximum < 99.5 = flag + k_n,
//     iridescenceThicknessMinimum = 1 + 100 k_spec + 100000 k_diff) on sky-facing faces (geometric n.y > .7):
//     (A) ?pmdpwetn=<k_n>: the tangent-space normal-map tilt x k_n (RT: normal -> geometric under the film; the chisel-stroke glints);
//     (C) ?pmdpwetenv=<k_spec>[,<k_diff>]: ENVIRONMENT radiance reaching such a hit x k_spec on the specular lobes (GGX + clearcoat) and
//     x k_diff on the diffuse lobe - the env NEE sample (lobe weights inside bsdfEval for that one evaluation) and the BSDF-sampled
//     ray that escapes to the sky right after the hit (x the lobe-weighted / plain BSDF ratio of its direction). Sun / lamp NEE,
//     bounce light and every other material untouched; MIS pdfs unchanged. pm34.
// 39. (r7 s3 deperf, parity #11, compile-time ?pmmossdetile=1, DEFAULT OFF) MOSS CARPET DE-TILING per hit (parity's photomode/mossdetile.js):
//     the live ground.js 3-lookup blend of the 0.6 m moss tile, on the patch-28 moss sentinel materials only (alphaTest 2^-12), after
//     getSurfaceRecord and before the denoiser AOV block. pm35.
//     38 S (2026-11-06, parity d13: the wet-top glints are the SUN's specular via the DIR-light NEE): ?pmdpwetsun=<k> weights the specular
//     lobes of the SUN NEE sample at wet-top hits (diffuse sun, lamps, env untouched); k_sun = 10 x the fractional part of the flag field.
//     (patch 39's default follows parity's mossdetile.js mossDetileOn.) pm36.
// 40. (2026-11-06, BSOD #6 / #7 safety) hard iteration caps on every unbounded / data-bounded loop (BVH 16384 visits, bounce / attenuate
//     loops budget + 8, lights / halos 1024); a cap hit drops the sample (vec4( 0 ) on all outputs; ?pmabortviz=1 = magenta). pm37.
//     pm38: patch 38 (A) + (C) DEFAULT ON (WET_DEFAULT; ?pmdpwet=0 off), k from materials.js (k_n 0.4 / k_spec 0.35 / k_diff 0.8).
//     pm39: WET_DEFAULT false again (wet-only off after d15 G3; pmbentall / pmfloorint unchanged).
// 41. (2026-11-09, GROUND step 1) ?pmffspec=1 (opt-in, photos via uniform pmFFSpec): a first-scatter mirror sample on a glossy surface
//     defers patch 21's clamp snapshot once, so fine one-bounce specular survives. pm40.
// 42. (2026-11-09, GROUND step 2) per-hit ground hook (parity groundpt.js), compiled only on prepared ?pmgroundpt pages; packs the env
//     weights into one texture to free the sampler unit for matint's layer array. pm41.
// 43. (2026-11-10, GROUND V2) water film = per-hit clearcoat at IOR 1.33 from the ground hook (prepared ?pmgroundpt pages only). pm42.
//     pm43: WET_DEFAULT true again (re-flip after the meter fix; k .4 / .35 / .8 in materials.js).
//     38 G (2026-11-10): ?pmdpwetgz=lo,hi fades k_spec to 1 at grazing views (|n_geo . v| < hi) on wet tops; WETGZ_DEFAULT null = off. pm44.
//     pm45: 38 G grazing fade DEFAULT ON (WETGZ_DEFAULT '0.3,0.5'); ?pmdpwet=0 = no wet-top code at all.
export const PM_SHADER_VERSION = 'pm45';
//     pm33: deperf DEFAULT ON per the client's yes / no (wall, grime, litter, stone): DP_ON; each switch's URL '=0' drops its part again.
// r7 s3 M4 DEPERF DEFAULTS (same scheme as WAX: dpParam = URL value, else the default when DP_ON; '0' = off)
// 2026-11-05 14:49Z: ON for the client-approved features (wall, grime, litter, stone) after the d3 / d6 512-spp finals, the d4 / d5 A/Bs and the client sheets review/flip
export const DP_ON = true;
export const DP_DEFAULTS = { pmdpcap: '1', pmdpgrime: '1', pmdplitter: '1', pmdpwall: '1', pmdpstone: '1', pmdphall: '0', pmdpedge: '0' };   // stone: refine.js, hall: textures.js, edge: patch 37
export function dpParam(q, k) { const v = q?.get?.(k); return v !== null && v !== undefined ? v : DP_ON ? DP_DEFAULTS[k] ?? null : null; }
/** r7 s3 deperf #8: does this page's tracer program carry patch 37 (per-hit EDGE + the gates)? (the page URL decides, like patch 35) */
// 2026-11-06 05:04Z (planner / parity #2, post-freeze): patch 38 DEFAULT ON (k in materials.js: k_n 0.4 / k_spec 0.35 / k_diff 0.8; sun untouched); ?pmdpwet=0 = the old program
export const WET_DEFAULT = true;   // 2026-11-09 12:22Z RE-FLIP (planner: after d18 + parity's meter fix; gate19 = pass); ?pmdpwet=0 = the old program
// (38 G) 2026-11-10: grazing fade of the wet-top env specular weight ('lo,hi' on |n.v|; null = off; ?pmdpwetgz overrides, '0' = off)
export const WETGZ_DEFAULT = '0.3,0.5';   // 2026-11-10 04:33Z FLIP (planner rule; d20 judged by eye); restore ?pmdpwet=0
export function dpWetCompiled(q = new URLSearchParams(globalThis.location?.search || '')) { if (q?.get?.('pmdpwet') === '0') return false; return WET_DEFAULT || ['pmdpwetn', 'pmdpwetenv', 'pmdpwetsun'].some((k) => { const v = q?.get?.(k); return v !== null && v !== undefined && v !== '' && v !== '0'; }); }   // patch 38
export function dpEdgeCompiled(q = new URLSearchParams(globalThis.location?.search || '')) { const v = dpParam(q, 'pmdpedge'); return v !== null && v !== undefined && v !== '0' && v !== ''; }
const dpOn = (v) => v !== null && v !== undefined && v !== '0' && v !== '';
// r7 s3 WAX DEFAULTS: one table for every M1-M5 switch (envlight.js, denoise.js, materials.js and patches 32 / 33 read it through
// waxParam): with WAX_ON the value below applies when the URL has no such param; '0' in the URL = the stage-2 behaviour.
// 2026-11-04 00:30Z: ON after the v2 512-spp A/B (shots/r7/s3/wax/v2: G2 wood strength on the column, G1 hall desat .7 = RT wall saturation)
export const WAX_ON = true;
export const WAX_DEFAULTS = { pmfilldiff: 'hallgate', pmhgmis: '1', pmhgdesat: '0.7', pmdnfloor: 'chroma', pmwoodspec: '0.5', pmwoodgloss: '0.8,0.8,2', pmwoodnrm: '4,1.6', pmccgrain: '1' };
/** URL value of a wax switch, else its default (WAX_ON), else null */
export function waxParam(q, k) { const v = q?.get?.(k); return v !== null && v !== undefined ? v : WAX_ON ? WAX_DEFAULTS[k] ?? null : null; }
export function hallGateOn(q) { return waxParam(q, 'pmfilldiff') === 'hallgate'; }
// r7 s3: the study / desk room (convert.js wood variants, envlight.js hall gate): x east of the study screen inside the hall footprint
export const STUDY_BOX = { x0: HALL.center[0] + HALL.openings.studyScreen.xr - 0.03, x1: HALL.center[0] + HALL.colX[3] + 0.6, z0: HALL.center[1] - 4.8, z1: HALL.center[1] + 4.8, y1: HALL.floorY + 6.5 };
export function inStudyBox(x, y, z) { const B = STUDY_BOX; return x > B.x0 && x < B.x1 && z > B.z0 && z < B.z1 && y < B.y1; }
// APPROVED-FRAME PROTECTION (?pmhgstudycam=0 = off): with the shot camera IN the study the gate and the derived wood stay off (stage-2
// look everywhere): the approved desk film sees the main hall blurred through the 落地罩 (f1 D1: that region -10 levels, greyer)
export function studyCamProtect(q, cam) { return q?.get?.('pmhgstudycam') !== '0' && q?.get?.('pmhgext') !== '1' && !!cam && inStudyBox(cam.x, cam.y, cam.z); }
// 33. (r7 s3 M3 / M5) WOOD GRAIN, compiled only with ?pmwoodgloss / ?pmwoodnrm (woodGrainOf): materials flagged by materials.js woodify
//     (iridescenceThicknessRange[0] = -1 - kr <= -1; iridescence is 0 everywhere, the thickness minimum is only read with a thickness
//     map) read the derived ORM layer (textures.js WoodBakeMaterial): roughness x (1 + kr x (1 - A)) (A = groove / latewood specular
//     occlusion), the clear coat's roughness = its factor x (1 + kr x (1 - A)) (no G: the varnish keeps its own level), and the baked
//     waviness slopes (R, B; amplitude x kW in the bake) are added to the normal-map normal and to the coat normal (the varnish follows
//     the planed surface). kr and kW are material-level (in-page A/B through ctx.params); the URL only compiles the patch in.
export function woodGrainOf(q) {
  const g = (waxParam(q, 'pmwoodgloss') || '').split(',').map(parseFloat), n = (waxParam(q, 'pmwoodnrm') || '').split(',').map(parseFloat);
  const gOn = Number.isFinite(g[0]) && g.some((v) => v > 0), nOn = Number.isFinite(n[0]) && n.some((v) => v > 0);
  if (!gOn && !nOn) return null;
  return { gloss: gOn, nrm: nOn };
}
export const PM_MOSS_HIT = 1;
// L1 understorey transport: compiled in only with ?pmunderlift=<k> > 0 while UNDER_DEFAULT is false (?pmunderlift=0 = off either way)
// r7 s3 (CLIENT DECISION 2026-11-03, planner 18:11Z): stage-2 opt-ins DEFAULT ON: understorey lift .7 (UNDER_DEFAULT true), crown
// lift .8 (CROWN_DEFAULT true, patch 27; session.js opt defaults), ?pmunderlift=0 / ?pmcrownlift=0 = the stage-2 default (off)
export const UNDER_DEFAULT = true;
export const CROWN_DEFAULT = true;
export function underOn(q) { const v = parseFloat(q?.get?.('pmunderlift')); return Number.isFinite(v) ? v > 0 : UNDER_DEFAULT; }

// W1 default: compiled-in and on unless ?pmcorgrade=0 (CORGRADE_DEFAULT false would compile it only with ?pmcorgrade=1: development gate,
// flipped on 2026-10-30 19:10Z after the a1 / a2 A/Bs)
export const CORGRADE_DEFAULT = true;
/** 42 (2026-11-15): single-output tracer, DEFAULT ON; ?pmsingle=0 = the old 5-target MRT tracer (session.js reads the same switch) */
export function singleOn(q = new URLSearchParams(globalThis.location?.search || '')) { return q?.get?.('pmsingle') !== '0'; }
export function corGradeOn(q) { const v = q?.get?.('pmcorgrade'); return v === '1' || (CORGRADE_DEFAULT && v !== '0'); }

const COR_DECL = /* glsl */`
	// r7 s2 (26): graded corridor fill (see header)
	uniform float pmCorOn;         // 0 = stage-1 corridor fill (F 1, no gate)
	uniform int pmCorN;            // segments in pmCorSeg
	uniform vec4 pmCorSeg[ 6 ];    // trimmed axis segments ( ax, az, bx, bz ): flat ends at segment 0's a and segment N-1's b
	uniform vec4 pmCorP;           // floorY, drip distance (1.40), normal look-ahead (0.35), grade width (1.5)
	uniform vec4 pmCorK;           // A, B, sheet cap, desaturation (all relative to the built panel strength)
	uniform vec4 pmCorK2;          // x: albedo-luminance cap of the opaque response (0 = off); y: down-facing near-field cut kd (0 = off),
	                               // z, w: its height ramp over the floor (cut fades out from z to w)
	uniform vec4 pmCorK3;          // x: pale floor on (1) / off (0); y, z: albedo-luminance ramp of the floor; w: ceiling boost
	float pmCorGate = 1.0, pmCorFt = 0.0, pmCorD = 1e4, pmCorFv = 1.0;
	float pmCorDist( vec2 q ) {
		float d = 1e4;
		for ( int i = 0; i < 6; i ++ ) {
			if ( i >= pmCorN ) break;
			vec4 sg = pmCorSeg[ i ];
			vec2 ab = sg.zw - sg.xy, aq = q - sg.xy;
			float t = dot( aq, ab ) / max( dot( ab, ab ), 1e-6 );
			if ( ( i == 0 && t < 0.0 ) || ( i == pmCorN - 1 && t > 1.0 ) ) continue;
			d = min( d, length( aq - ab * clamp( t, 0.0, 1.0 ) ) );
		}
		return d;
	}
	float pmCorFoot( vec3 p, float d ) {
		float hy = p.y - pmCorP.x;
		return d <= pmCorP.y + 0.05 && hy < 3.1 ? smoothstep( 0.5, 1.1, hy ) : 0.0;
	}
`;
const COR_FN = /* glsl */`
	// position-only bound of the corridor lift at p (selection weight of the tag-2 lights): foot x cover x the grade's upper bound
	// (|0.35 n.xz| <= 0.35 -> dist(q) >= dist(p) - 0.35)
	float pmCorGateAt( vec3 p ) {
		pmCorD = 1e4;
		if ( pmCorOn < 0.5 ) return 1.0;
		pmCorD = pmCorDist( p.xz );
		float f = pmCorFoot( p, pmCorD );
		if ( f <= 0.0 ) return 0.0;
		return f * pmFillCover( p ) * ( pmCorK.x + max( pmCorK.y, 0.0 ) * smoothstep( 0.0, pmCorP.w, pmCorP.y + pmCorP.z - pmCorD ) );
	}
	// the lift factor at p with shading normal n (pmCorD = dist(p) from pmCorGateAt at this vertex)
	float pmCorEmit( vec3 p, vec3 n ) {
		pmCorFv = 1.0;
		if ( pmCorOn < 0.5 ) return 1.0;
		float f = pmCorFoot( p, pmCorD );
		if ( f <= 0.0 ) return 0.0;
		float F = pmCorK.x + pmCorK.y * smoothstep( 0.0, pmCorP.w, pmCorP.y - pmCorDist( p.xz + pmCorP.z * n.xz ) );
		if ( pmTrans != 0.0 ) F = min( F, pmCorK.z );   // translucent sheets / lamp shells (lantern silk is leaf mode, -0.6)
		// fix1: horizontal UNDERSIDES in the panels' near field (beam / fang / lattice bottoms, 0.6-1.2 m over the panel) took the most
		// fill of any surface (pale stripe under the bend beam); the live lift there is the dark floor's: cut, ceiling kept
		// (faces from 45 deg down count: the beams' lower chamfers carried the stripe) and a CEILING boost pmCorK3.w for the rafters /
		// boards above the beams (hy > cut ramp end - 0.1): deeper under the roof also means higher up
		else {
			float hy = p.y - pmCorP.x;
			if ( pmCorK2.y > 0.0 ) F *= 1.0 - pmCorK2.y * smoothstep( 0.35, 0.8, - n.y ) * ( 1.0 - smoothstep( pmCorK2.z, pmCorK2.w, hy ) );
			F *= 1.0 + pmCorK3.w * smoothstep( pmCorK2.w - 0.1, pmCorK2.w + 0.2, hy );
		}
		F = max( F, 0.0 );
		pmCorFv = F;
		return f * F;
	}
`;

function rep(src, anchor, by, all = false) {
  if (!src.includes(anchor)) throw new Error('[photomode] shader anchor not found: ' + anchor.slice(0, 80));
  return all ? src.split(anchor).join(by) : src.replace(anchor, by);
}

const HELPERS = /* glsl */`
	// ---- r5: packed vertex attributes (convert.js): L0 = ( oct normal snorm16x2, oct tangent snorm16x2,
	//      half( translucency, tangent.w ), half( r, g ) ), L1 = ( uv.x bits, uv.y bits, half( metalness, emission ), half( b, roughness ) )
	uvec4 pmAttrFetch( usampler2DArray tex, int layer, uint index ) {
		uint width = uint( textureSize( tex, 0 ).x );
		return texelFetch( tex, ivec3( int( index % width ), int( index / width ), layer ), 0 );
	}
	vec3 pmOctDecode( vec2 e ) {
		vec3 v = vec3( e, 1.0 - abs( e.x ) - abs( e.y ) );
		if ( v.z < 0.0 ) v.xy = ( 1.0 - abs( v.yx ) ) * vec2( v.x >= 0.0 ? 1.0 : - 1.0, v.y >= 0.0 ? 1.0 : - 1.0 );
		return normalize( v );
	}
	vec4 pmAttrVertex( usampler2DArray tex, int layer, uint index ) {
		if ( layer == 2 ) { uvec4 b = pmAttrFetch( tex, 1, index ); return vec4( uintBitsToFloat( b.x ), uintBitsToFloat( b.y ), unpackHalf2x16( b.z ) ); }
		uvec4 a = pmAttrFetch( tex, 0, index );
		if ( layer == 0 ) return vec4( pmOctDecode( unpackSnorm2x16( a.x ) ), unpackHalf2x16( a.z ).x );
		if ( layer == 1 ) return a.y == 0u ? vec4( 0.0 ) : vec4( pmOctDecode( unpackSnorm2x16( a.y ) ), unpackHalf2x16( a.z ).y );
		uvec4 b = pmAttrFetch( tex, 1, index );
		return vec4( unpackHalf2x16( a.w ), unpackHalf2x16( b.w ) );
	}
	vec4 textureSampleBarycoord( usampler2DArray tex, int layer, vec3 barycoord, uvec3 faceIndices ) {
		return barycoord.x * pmAttrVertex( tex, layer, faceIndices.x ) + barycoord.y * pmAttrVertex( tex, layer, faceIndices.y )
			+ barycoord.z * pmAttrVertex( tex, layer, faceIndices.z );
	}

	// ---- photomode helpers
	uniform sampler2DArray pmTextures2;
	uniform sampler2DArray pmTextures3;
	#define iesProfiles pmTextures2     // IES profiles are unused: their sampler unit goes to the 2nd texture array (16-unit limit)
	uniform float pmSplit;
	uniform float pmSplit2;
	uniform float pmSunCos;
	uniform vec3 pmFogColor;
	uniform vec3 pmFogParams;     // density at y=0 (1/m), height falloff (1/m), enabled
	uniform float pmClamp;
	uniform float pmFFClamp;      // r7 (21): per-sample luminance clamp of the indirect part (traced units), 0 = off
	uniform float pmSkyFog;       // r7 (23): 1 = the camera-visible sky is also written to AOV 4 (sky parity, session.js)
	uniform float pmDofCap;       // r7 (22): max CoC radius in px at 1440 lines, 0 = physical thin lens
	uniform vec2 pmPortalMir;     // r7 (24): portals hidden from vertices with roughness < x (fade to y); y <= 0 = off
	float pmPrevRough = 1.0;                                  // r7 (24): roughness of the vertex the current ray left
	uniform float pmDofSide;      // r7 (22): which side of the focus plane is capped: 0 both, 1 near only, 2 far only
	vec3 pmPinO; vec3 pmPinD; vec3 pmFocalP; vec3 pmApOff;   // r7 (22): pinhole ray, focal point, aperture offset
	vec3 pmDirect; bool pmSnap;                              // r7 (21): radiance before the first opaque scatter's successors
	uniform float pmOutHaze;      // r5: aerial perspective outside the garden walls (walls module HAZE), 0 = off
	uniform vec4 pmOutHazeP;      // r7: the walls module's LIVE haze constants (start m, rate 1/m, max) = ctx.registry.walls.haze
	uniform vec2 pmGardenHalf;    // half extents of the garden wall line (+ 0.7 m)

	vec4 pmTex( vec3 c ) {
		if ( c.z < pmSplit - 0.5 ) return texture( textures, c );
		if ( c.z < pmSplit2 - 0.5 ) return texture( pmTextures2, vec3( c.xy, c.z - pmSplit ) );
		return texture( pmTextures3, vec3( c.xy, c.z - pmSplit2 ) );
	}
	vec3 pmSphere( vec2 u ) {
		float z = 1.0 - 2.0 * u.x; float r = sqrt( max( 0.0, 1.0 - z * z ) ); float p = 6.28318530718 * u.y;
		return vec3( r * cos( p ), r * sin( p ), z );
	}
	vec3 pmCone( vec3 dir, vec2 u, float cosMax ) {
		float c = 1.0 - u.x * ( 1.0 - cosMax ); float s = sqrt( max( 0.0, 1.0 - c * c ) ); float p = 6.28318530718 * u.y;
		vec3 t = normalize( abs( dir.y ) < 0.99 ? cross( dir, vec3( 0.0, 1.0, 0.0 ) ) : cross( dir, vec3( 1.0, 0.0, 0.0 ) ) );
		vec3 b = cross( dir, t );
		return normalize( dir * c + ( t * cos( p ) + b * sin( p ) ) * s );
	}
	uniform float pmShelterLayer;      // layer of 'textures' holding the shelter height map (< 0: none)
	uniform vec4 pmShelterBounds;      // minX, minZ, sizeX, sizeZ
	uniform vec2 pmShelterRange;       // height range of the normalised map
	// 1 where something solid (roof, eave, rock overhang) is above p: the air there is not lit by the sky
	float pmSheltered( vec3 p ) {
		vec2 uv = vec2( ( p.x - pmShelterBounds.x ) / pmShelterBounds.z, 1.0 - ( p.z - pmShelterBounds.y ) / pmShelterBounds.w );
		if ( pmShelterLayer < 0.0 || any( lessThan( uv, vec2( 0.0 ) ) ) || any( greaterThan( uv, vec2( 1.0 ) ) ) ) return 0.0;
		float h = mix( pmShelterRange.x, pmShelterRange.y, texture( textures, vec3( uv, pmShelterLayer ) ).r );
		return smoothstep( 0.05, 0.45, h - p.y );
	}
	// analytic height fog over a segment (core/fog.js formula). The real-time fog adds fogColor everywhere; here the
	// in-scatter is the SKY-lit drizzle mist, so the part of the segment under cover (4 samples over its first
	// 40 m, rain-occlusion map) carries none: rooms, porches and pavilions stay clear instead of veiled.
	float pmFogT( vec3 o, vec3 d, float dist ) {
		if ( pmFogParams.z < 0.5 ) return 1.0;
		float k = max( pmFogParams.y, 1e-4 );
		float camH = max( o.y, - 1.0 );
		float ry = d.y * dist;
		float integ = abs( ry ) > 1e-3 ? ( 1.0 - exp( - k * ry ) ) / ( k * ry ) : 1.0;
		float amount = pmFogParams.x * exp( - k * camH ) * integ * dist;
		float near = min( dist, 40.0 ), cov = 0.0;
		for ( int i = 0; i < 4; i ++ ) cov += pmSheltered( o + d * ( near * ( float( i ) + 0.5 ) * 0.25 ) );
		amount *= 1.0 - 0.25 * cov * near / max( dist, 1e-4 );
		return exp( - max( amount, 0.0 ) );
	}
	vec3 pmAovA, pmAovN; float pmAovZ; bool pmAovSet;
	vec3 pmFogAcc;                // sky-lit mist in-scatter along the camera path (AOV 4, rescaled by the display)
	// diffuse translucency of the current surface (normal layer .w, see materials.js): > 0 sheet, < 0 leaf
	float pmTrans = 0.0;
	// r7 fix1 (P4c): true while the current hit is the camera's own (first, non-transmissive) hit (patch 14b, ?pmleafback1)
	bool pmCamHit = true;
	// r6 fix 2 (14b): colour of the light a LEAF transmits (material attenuationColor, see materials.js leafTints); 1 elsewhere
	vec3 pmLobeTint = vec3( 1.0 );
	bool pmTransBounce = false;
	vec3 pmOrgFront, pmOrgBack;
	float pmLightSel = 1.0;
	uint pmPickL = 0u;          // r7 fix2 (25): index of the light the NEE picked (patch 12)
	// next-event selection state (see directLightContribution): sum of light weights at the shading point, the
	// probability of sampling the environment there, and the point itself — reused by the MIS weights when the
	// next BSDF-sampled ray hits the environment or an area light
	uniform float pmEnvW;          // irradiance estimate of the environment (pi x mean radiance x 1.5)
	float pmWSum = 0.0, pmLastEnvP = 1.0;
	vec3 pmLastP = vec3( 0.0 );
	// estimated irradiance from light i at p (selection weight): point / spot I / d² (0 past a cutoff),
	// directional E, one-sided area light (emits toward -(u x v)) L x A x cos_light / d²
	/*@crownDecl*/
	/*@underDecl*/
	/*@corDecl*/
	float pmLightWeight( sampler2D lights, uint i, vec3 p ) {
		vec4 a = texelFetch1D( lights, i * 6u ), b = texelFetch1D( lights, i * 6u + 1u );
		int t = int( round( a.a ) );
		float w = b.a * dot( b.rgb, vec3( 0.2126, 0.7152, 0.0722 ) );
		if ( t == 4 || t == 2 ) {     // point / spot
			vec4 c = texelFetch1D( lights, i * 6u + 4u );
			vec3 dl = a.xyz - p; float d2 = dot( dl, dl );
			w *= ( c.b > 0.0 && d2 > c.b * c.b ) ? 0.0 : 1.0 / max( d2, max( c.r * c.r, 0.01 ) );
		} else if ( t == 0 || t == 1 ) {
			vec4 c = texelFetch1D( lights, i * 6u + 2u ), e = texelFetch1D( lights, i * 6u + 3u );
			vec3 n = normalize( cross( c.xyz, e.xyz ) );
			vec3 dl = p - a.xyz; float d2 = dot( dl, dl );
			// points beside or just behind the plane still see part of the rectangle (half its extent)
			float cl = clamp( ( dot( dl, - n ) + 0.5 * sqrt( e.w ) ) * inversesqrt( d2 + 0.25 * e.w ), 0.0, 1.0 );
			w *= e.w * cl / max( d2, e.w );
			/*@corW*/
		}
		return max( w, 0.0 );
	}
	uniform float pmSpecialStart;   // first material index that is not plain opaque
	uniform float pmAlphaStart;     // first alpha-tested material index
	bool pmAlphaReject( uvec3 face, vec3 bary ) {
		uint mi = uTexelFetch1D( materialIndexAttribute, face.x ).r;
		if ( float( mi ) < pmAlphaStart - 0.5 ) return false;
		uint base = mi * uint( MATERIAL_PIXELS );
		vec4 s0 = texelFetch1D( materials, base );
		vec4 s13 = texelFetch1D( materials, base + 13u );
		if ( s13.b <= 0.0 ) return false;
		vec4 pmL2 = textureSampleBarycoord( attributesArray, ATTR_UV, bary, face ); vec2 uv = pmL2.xy;   // (u, v, metal x, em mask)
		float a = s13.g;
		if ( s0.a > - 0.5 ) {
			vec4 r1 = texelFetch1D( materials, base + 15u ), r2 = texelFetch1D( materials, base + 16u );
			a *= pmTex( vec3( dot( r1.xyz, vec3( uv, 1.0 ) ), dot( r2.xyz, vec3( uv, 1.0 ) ), s0.a ) ).a;
		}
		if ( s13.r > - 0.5 ) {
			vec4 r1 = texelFetch1D( materials, base + 45u ), r2 = texelFetch1D( materials, base + 46u );
			a *= pmTex( vec3( dot( r1.xyz, vec3( uv, 1.0 ) ), dot( r2.xyz, vec3( uv, 1.0 ) ), s13.r ) ).x;
		}
		// r7 s2 (28, r7_s2_pt_surf W2 request): PER-HIT MOSS COVERAGE. alphaTest == 2^-12 exactly is the 'moss per-hit' sentinel
		// (materials.js / convert.js, built only when PM_MOSS_HIT): the threshold is the vertex-interpolated live moss level
		// T = lev + (1 - cov) x 0.95 carried in the em-mask channel (layer 2 .w; the moss is not emissive) -> H >= T per hit like
		// the live plants/ground.js rule, instead of one of 13 shell copies per triangle. Other materials: unchanged.
		float pmThr = s13.b;
		if ( s13.b == 0.000244140625 ) pmThr = pmL2.w;
		/*@underReject*/
		return a < pmThr;
	}
	vec3 pmClampL( vec3 c ) {
		float l = dot( c, vec3( 0.2126, 0.7152, 0.0722 ) );
		return l > pmClamp ? c * ( pmClamp / l ) : c;
	}
`;


const NEE = /* glsl */`
	// ---- lamp light scattered by the mist and the falling drizzle along camera rays (single scattering).
	//      Lamp pick by its unshadowed in-scatter integral along the segment, I x (theta_b - theta_a) / b;
	//      equi-angular distance sampling (Kulla & Fajardo 2012) handles the 1 / r² peak; a real shadow ray
	//      gives the visibility (no glow through walls); mist = the height fog (thinner under cover), drizzle
	//      strongly forward-scattering and only where it falls (shelter map) — the lantern halos of the live view.
	uniform float pmScatter;       // 0: off
	uniform float pmRainSigma;     // drizzle scattering coefficient (1/m)
	uniform int pmPointStart, pmPointEnd;   // the lamps' index range in the light list (envlight.js order)
	float pmHG( float c, float g ) { float g2 = g * g; return ( 1.0 - g2 ) / ( 4.0 * PI * pow( max( 1.0 + g2 - 2.0 * g * c, 1e-4 ), 1.5 ) ); }
	float pmHaloWeight( uint i, vec3 o, vec3 d, float tmax ) {
		vec4 a = texelFetch1D( lights.tex, i * 6u ), b = texelFetch1D( lights.tex, i * 6u + 1u );
		if ( int( round( a.a ) ) != POINT_LIGHT_TYPE ) return 0.0;
		float delta = dot( a.xyz - o, d );
		float h = max( length( o + d * delta - a.xyz ), 0.03 );
		float span = atan( ( tmax - delta ) / h ) - atan( - delta / h );
		return max( b.a * dot( b.rgb, vec3( 0.2126, 0.7152, 0.0722 ) ) * span / h, 0.0 );
	}
	vec3 pmLampScatter( RenderState state, vec3 o, vec3 d, float tmax ) {
		uint i0 = uint( pmPointStart ), i1 = min( uint( pmPointEnd ), lights.count );
		float W = 0.0;
		for ( uint i = i0; i < i1; i ++ ) W += pmHaloWeight( i, o, d, tmax );
		if ( W <= 0.0 ) return vec3( 0.0 );
		vec4 r4 = rand4( 19 );
		uint l = i1 - 1u; float wl = 0.0, acc = 0.0, u = r4.x * W;
		for ( uint i = i0; i < i1; i ++ ) { float w = pmHaloWeight( i, o, d, tmax ); acc += w; if ( u < acc ) { l = i; wl = w; break; } }
		if ( wl <= 0.0 ) return vec3( 0.0 );
		Light light = readLightInfo( lights.tex, l );
		vec3 lp = light.u + pmSphere( r4.zw ) * light.radius;
		float delta = dot( lp - o, d );
		float h = max( length( o + d * delta - lp ), 1e-3 );
		float ta = atan( - delta / h ), tb = atan( ( tmax - delta ) / h );
		float t = delta + h * tan( mix( ta, tb, r4.y ) );
		float dt = t - delta;
		float pdf = h / ( max( tb - ta, 1e-6 ) * ( h * h + dt * dt ) );
		vec3 x = o + d * t;
		vec3 tl = lp - x; float r2 = max( dot( tl, tl ), 1e-4 ); float r = sqrt( r2 ); vec3 wi = tl / r;
		float sh = pmSheltered( x );
		float sFog = pmFogParams.x * exp( - max( pmFogParams.y, 1e-4 ) * max( x.y, - 1.0 ) ) * ( 1.0 - 0.9 * sh );
		float sRain = pmRainSigma * ( 1.0 - sh );
		float cs = dot( wi, d );        // light travelling lamp -> x -> camera: forward scattering toward the lamp
		float ph = sFog * pmHG( cs, 0.3 ) + sRain * pmHG( cs, 0.75 );
		if ( ph <= 0.0 ) return vec3( 0.0 );
		Ray sr; sr.origin = x; sr.direction = wi;
		vec3 att;
		state.isShadowRay = true;        // lamp shells (castShadow = false) do not block their own light
		if ( attenuateHit( state, sr, r, att ) ) return vec3( 0.0 );
		vec3 Le = light.color * light.intensity / r2;
		return pmClampL( att * Le * ph * pmScatter / ( pdf * wl / W ) );
	}
	// ---- diffuse translucency lobe around the library BSDF (paper, gauze, leaves). Weights: reflection wR
	//      (sheet: 1 - t, leaf: 1), transmission wT = |t| x albedo, cosine-distributed into the back hemisphere;
	//      the lobe is picked with probability pT = wT / (wR + wT) and both pdfs are scaled to match (MIS-consistent).
	float pmTransWeights( SurfaceRecord surf, out float wR, out float pT ) {
		float t = abs( pmTrans ) * ( 1.0 - surf.metalness );
		wR = pmTrans > 0.0 ? 1.0 - t : 1.0;
		pT = t / max( wR + t, 1e-6 );
		return t;
	}
	ScatterRecord bsdfSample( vec3 worldWo, SurfaceRecord surf ) {
		pmTransBounce = false;
		if ( pmTrans == 0.0 || surf.volumeParticle ) return pmBsdfSampleLib( worldWo, surf );
		float wR, pT;
		float wT = pmTransWeights( surf, wR, pT );
		ScatterRecord rec;
		if ( rand( 17 ) < pT ) {
			vec3 wi = sampleSphere( rand2( 18 ) ); wi.z += 1.0; wi = normalize( wi );
			rec.direction = normalize( surf.normalBasis * vec3( wi.xy, - wi.z ) );
			rec.pdf = pT * wi.z / PI;
			rec.color = wT * pmLobeTint * surf.color * wi.z / PI;
			rec.specularPdf = 0.0;
			pmTransBounce = true;
			return rec;
		}
		rec = pmBsdfSampleLib( worldWo, surf );
		rec.pdf *= 1.0 - pT; rec.specularPdf *= 1.0 - pT; rec.color *= wR;
		return rec;
	}
	float bsdfResult( vec3 worldWo, vec3 worldWi, SurfaceRecord surf, inout vec3 color ) {
		if ( pmTrans == 0.0 || surf.volumeParticle ) return pmBsdfResultLib( worldWo, worldWi, surf, color );
		float wR, pT;
		float wT = pmTransWeights( surf, wR, pT );
		if ( dot( worldWi, surf.faceNormal ) < 0.0 ) {
			float c = max( - dot( worldWi, surf.normal ), 0.0 );
			color = wT * pmLobeTint * surf.color * c / PI;
			return pT * c / PI;
		}
		float p = pmBsdfResultLib( worldWo, worldWi, surf, color );
		color *= wR;
		return p * ( 1.0 - pT );
	}

	// r7 (24): the daylight / moonlight portals are fill lights standing in for the sky through an opening; a near-mirror
	// (pond water) must show the opening, not the light: their NEE and their BSDF-sampled hits fade out below roughness x..y
	float pmPortalK( float r ) { return pmPortalMir.y > 0.0 ? smoothstep( pmPortalMir.x, pmPortalMir.y, r ) : 1.0; }
	// r7 fix2 (25): fill lights (tagged in s2.a) are a diffuse lift: diffuse lobe only (library diffuseEval, x (1 - transmission)
	// as in bsdfEval), plus the translucency lobe; the pdf is the diffuse one (only tested > 0: the NEE of a fill has no MIS)
	float pmFillTag( uint i ) { return texelFetch1D( lights.tex, i * 6u + 2u ).a; }
	bool pmIsFill( uint i ) { return pmFillTag( i ) > 0.5; }
	// tag 2 (corridor panels): the lift of a COVERED walkway only - points with no roof / eave above them (garden ground, the
	// maple outside the eave line: rain-occlusion map, foliage not in it) get none; 1 with no shelter map
	float pmFillCover( vec3 p ) {
		vec2 uv = vec2( ( p.x - pmShelterBounds.x ) / pmShelterBounds.z, 1.0 - ( p.z - pmShelterBounds.y ) / pmShelterBounds.w );
		if ( pmShelterLayer < 0.0 || any( lessThan( uv, vec2( 0.0 ) ) ) || any( greaterThan( uv, vec2( 1.0 ) ) ) ) return 1.0;
		float h = mix( pmShelterRange.x, pmShelterRange.y, textureLod( textures, vec3( uv, pmShelterLayer ), 0.0 ).r );
		return smoothstep( - 0.02, 0.08, h - p.y );
	}
	/*@corFn*/
	float pmBsdfDiffLib( vec3 worldWo, vec3 worldWi, SurfaceRecord surf, inout vec3 color ) {
		if ( surf.volumeParticle ) { color = surf.color / ( 4.0 * PI ); return 1.0 / ( 4.0 * PI ); }
		vec3 wo = normalize( surf.normalInvBasis * worldWo );
		vec3 wi = normalize( surf.normalInvBasis * worldWi );
		color = vec3( 0.0 );
		if ( wi.z <= 0.0 ) return 0.0;
		float p = diffuseEval( wo, wi, getHalfVector( wi, wo, surf.eta ), surf, color );
		color *= 1.0 - surf.transmission;
		return p;
	}
	float pmBsdfDiffuse( vec3 worldWo, vec3 worldWi, SurfaceRecord surf, inout vec3 color ) {
		if ( pmTrans == 0.0 || surf.volumeParticle ) return pmBsdfDiffLib( worldWo, worldWi, surf, color );
		float wR, pT;
		float wT = pmTransWeights( surf, wR, pT );
		if ( dot( worldWi, surf.faceNormal ) < 0.0 ) {
			float c = max( - dot( worldWi, surf.normal ), 0.0 );
			color = wT * pmLobeTint * surf.color * c / PI;
			return pT * c / PI;
		}
		float p = pmBsdfDiffLib( worldWo, worldWi, surf, color );
		color *= wR;
		return p * ( 1.0 - pT );
	}
	vec3 directLightContribution( vec3 worldWo, SurfaceRecord surf, RenderState state, vec3 rayOrigin ) {
		vec3 result = vec3( 0.0 );
		pmPrevRough = surf.transmission > 0.5 ? surf.roughness : 1.0;   // transmissive near-mirrors only (water, glass)
		// environment vs lights by estimated irradiance at this point (the library splits uniformly: with 26 lamps /
		// portals the overcast sky — the main light by day — got 1 shadow ray in 27); kept within [5%, 95%]
		bool envOK = envMapInfo.totalSum != 0.0 && environmentIntensity != 0.0;
		float wl = 0.0;
		/*@corGate*/
		for ( uint i = 0u; i < lights.count; i ++ ) wl += pmLightWeight( lights.tex, i, rayOrigin );
		float pEnv = ! envOK ? 0.0 : wl <= 0.0 ? 1.0 : clamp( pmEnvW / max( pmEnvW + wl, 1e-8 ), 0.05, 0.95 );
		pmWSum = wl; pmLastEnvP = pEnv; pmLastP = rayOrigin;
		bool useEnv = rand( 5 ) < pEnv;
		bool useLight = ! useEnv && wl > 0.0;
		vec3 dir = vec3( 0.0, 1.0, 0.0 ), emission = vec3( 0.0 );
		float dist = INFINITY, pdf = 0.0;
		bool deltaLight = false, fillL = false;
		if ( useLight ) {
			LightRecord lightRec = randomLightSample( lights.tex, iesProfiles, lights.count, rayOrigin, rand3( 6 ) );
			dir = lightRec.direction; dist = lightRec.dist; emission = lightRec.emission;
			pdf = pmLightSel > 0.0 ? lightRec.pdf * pmLightSel * ( 1.0 - pEnv ) : 0.0;
			deltaLight = lightRec.type == SPOT_LIGHT_TYPE || lightRec.type == DIR_LIGHT_TYPE || lightRec.type == POINT_LIGHT_TYPE;
			/*@crownSun*/
			/*@underSun*/
			if ( lightRec.type == RECT_AREA_LIGHT_TYPE ) {
				emission *= pmPortalK( pmPrevRough );
				float ft = pmFillTag( pmPickL ); fillL = ft > 0.5;
				if ( ft > 1.5 ) emission *= pmFillCover( rayOrigin ) /*@corEmit*/;
				/*@corTag*/
			}
		} else if ( useEnv ) {
			vec3 envColor, envDirection;
			float envPdf = sampleEquirectProbability( rand2( 7 ), envColor, envDirection );
			dir = invEnvRotation3x3 * envDirection; emission = environmentIntensity * envColor;
			pdf = envPdf * pEnv;
		}
		bool back = ! surf.volumeParticle && dot( surf.faceNormal, dir ) < 0.0;
		bool valid = pdf > 0.0 && ( ! back || pmTrans != 0.0 ) && isDirectionValid( dir, surf.normal, surf.faceNormal );
		if ( valid ) {
			Ray shadowRay;
			shadowRay.origin = surf.volumeParticle ? rayOrigin : back ? pmOrgBack : pmOrgFront;
			shadowRay.direction = dir;
			vec3 attenuatedColor;
			/*@crownSet*/
			/*@underSet*/
			if ( ! attenuateHit( state, shadowRay, dist, attenuatedColor ) ) {
				vec3 sampleColor;
				/*@underPost*/
				float matPdf = fillL /*@crownDiff*/ /*@underDiff*/ ? pmBsdfDiffuse( worldWo, dir, surf, sampleColor ) : bsdfResult( worldWo, dir, surf, sampleColor );
				/*@corDesat*/
				if ( matPdf > 0.0 && all( greaterThanEqual( sampleColor, vec3( 0.0 ) ) ) ) {
					float w = deltaLight || fillL /*@crownDiff*/ /*@underDiff*/ ? 1.0 : misHeuristic( pdf, matPdf );
					result = attenuatedColor * emission * state.throughputColor * sampleColor * w / pdf;
				}
			}
		}
		/*@crownReset*/
		/*@underReset*/
		return result;
	}
`;

/** the real-time sky fragment shader (core/env.js) as a GLSL function pmSky( dir ) -> radiance */
export function skyFunction(fs) {
  if (!fs.includes('varying vec3 vDir;') || !fs.includes('void main()')) throw new Error('[photomode] unexpected sky shader');
  let s = fs.replace('varying vec3 vDir;', 'vec3 pmSkyDir;');
  s = s.replace(/\bvDir\b/g, 'pmSkyDir').replace(/\bhash\b/g, 'pmSkyHash').replace(/\bvnoise\b/g, 'pmSkyNoise').replace(/\bfbm\b/g, 'pmSkyFbm');
  s = s.replace('void main()', 'void pmSkyMain()').replace(/gl_FragColor/g, 'pmSkyOut');
  return '\n\tvec4 pmSkyOut;\n' + s + '\n\tvec3 pmSky( vec3 dir ) { pmSkyDir = dir; pmSkyMain(); return max( pmSkyOut.rgb, vec3( 0.0 ) ); }\n';
}

export function patchPathTracingShader(src, skyFs) {
  let s = src;
  // free a sampler unit (ANGLE/D3D11: 16 per stage): drop the IES array, aliased to pmTextures2 below
  s = rep(s, 'uniform sampler2DArray iesProfiles;', '');
  // 18. packed vertex attributes (usampler2DArray, decoded by the textureSampleBarycoord overload in HELPERS)
  s = rep(s, 'uniform sampler2DArray attributesArray;', 'uniform usampler2DArray attributesArray;');
  s = rep(s, 'SurfaceHit surfaceHit, sampler2DArray attributesArray,', 'SurfaceHit surfaceHit, usampler2DArray attributesArray,');
  // helpers right after the 'textures' sampler declaration (before the light sampling functions use them)
  s = rep(s, 'uniform sampler2DArray textures;', 'uniform sampler2DArray textures;\n' + HELPERS + (skyFs ? skyFunction(skyFs) : ''));
  // camera-visible sky: evaluated analytically (crisp clouds, frees the background sampler unit)
  if (skyFs) s = rep(s, 'return environmentIntensity * sampleEquirectColor( envMapInfo.map, sampleDir );', 'return pmSky( sampleDir );');
  // 20. (r6 video) DECORRELATED SAMPLER: the library's stratified list gives every pixel the SAME stratified point per
  //     sample, shifted by ONE blue-noise scalar on all dimensions (fract( s + seed.r )): the pixels of one sample
  //     only see a 1-D diagonal slice of each 2-D domain (light pick, sun cone, BSDF lobe), so the whole frame's
  //     brightness moves with the sample set — measured +-12 % frame mean between 32-spp video frames (the film's
  //     "pumping"). pmDecor = 1 rotates the stratified point by an independent per-pixel, per-dimension, per-bounce
  //     hash (Cranley-Patterson rotation done right): each pixel keeps its stratification, pixels decorrelate.
  //     Default 0 (photos keep the blue-noise look); the 视频 preset sets it (session.js / video/pt.js).
  s = rep(s, 'uniform sampler2D stratifiedTexture;', `uniform sampler2D stratifiedTexture;
	uniform float pmDecor;
	uvec4 pmPcg4d( uvec4 v ) {
		v = v * 1664525u + 1013904223u;
		v.x += v.y * v.w; v.y += v.z * v.x; v.z += v.x * v.y; v.w += v.y * v.z;
		v ^= v >> 16u;
		v.x += v.y * v.w; v.y += v.z * v.x; v.z += v.x * v.y; v.w += v.y * v.z;
		return v;
	}`);
  s = rep(s, 'return fract( stratifiedSample + pixelSeed.r ); // blue noise + stratified samples', `if ( pmDecor > 0.5 ) {
			uvec4 pmH = pmPcg4d( uvec4( sobolPixelIndex, uint( v ), sobolBounceIndex, 0x9e3779b9u ) );
			return fract( stratifiedSample + vec4( pmH >> 8u ) * ( 1.0 / 16777216.0 ) );
		}
		return fract( stratifiedSample + pixelSeed.r ); // blue noise + stratified samples`);
  // 1. texture arrays
  s = rep(s, 'texture2D( textures, vec3(', 'pmTex( vec3(', true);
  // 2. vertex colour alpha = emission mask
  s = rep(s, 'albedo *= vertexColor;', 'albedo.rgb *= vertexColor.rgb;', true);
  s = rep(s, 'vec3 emission = material.emissiveIntensity * material.emissive;',
    `roughness *= max( vertexColor.a, 0.0 );
		metalness *= pmUVX.z;
		vec3 emission = material.emissiveIntensity * material.emissive * max( pmUVX.w, 0.0 );`);
  // uv attribute layer carries (u, v, metalness multiplier, emission mask) — see convert.js / capture.js
  s = rep(s, 'vec2 uv = textureSampleBarycoord( attributesArray, ATTR_UV, surfaceHit.barycoord, surfaceHit.faceIndices.xyz ).xy;',
    'vec4 pmUVX = textureSampleBarycoord( attributesArray, ATTR_UV, surfaceHit.barycoord, surfaceHit.faceIndices.xyz ); vec2 uv = pmUVX.xy;', true);
  // 3. roughness clamp
  s = rep(s, 'surf.roughness = roughness * roughness;', 'roughness = clamp( roughness, 0.02, 1.0 );\n\t\tsurf.roughness = roughness * roughness;');
  // 4. point light radius
  s = rep(s, 'vec3 lightRay = light.u - rayOrigin;', 'vec3 lightRay = light.u + pmSphere( ruv.yz ) * light.radius - rayOrigin;');
  // 5. sun cone
  s = rep(s, 'rec.direction = light.u;', 'rec.direction = pmCone( light.u, ruv.yz, pmSunCos );');
  // 6. height fog per segment (main loop only: the attenuateHit call passes 'fogMaterial', not 'state.fogMaterial')
  s = rep(s, 'int hitType = traceScene( ray, state.fogMaterial, surfaceHit );',
    `int hitType = traceScene( ray, state.fogMaterial, surfaceHit );
						if ( pmScatter > 0.0 && pmFogParams.z > 0.5 && ( state.firstRay || state.transmissiveRay ) && hitType != FOG_HIT ) {
							gl_FragColor.rgb += state.throughputColor * pmLampScatter( state, ray.origin, ray.direction, hitType == SURFACE_HIT ? surfaceHit.dist : 80.0 );
						}
						if ( hitType == SURFACE_HIT ) {
							float pmT = pmFogT( ray.origin, ray.direction, surfaceHit.dist );
							vec3 pmF = state.throughputColor * ( 1.0 - pmT ) * pmFogColor;
							gl_FragColor.rgb += pmF;
							if ( state.firstRay || state.transmissiveRay ) pmFogAcc += pmF;
							state.throughputColor *= pmT;
							// r5: the live view's extra aerial perspective for everything outside the garden walls (walls module
							// HAZE, terrain outer plain): the town dissolves into the drizzle haze with distance (camera rays)
							if ( pmOutHaze > 0.0 && state.firstRay && float( uTexelFetch1D( materialIndexAttribute, surfaceHit.faceIndices.x ).r ) < pmAlphaStart - 0.5 ) {   // not on foliage cards (the live groves get no HAZE)
								vec3 pmHp = ray.origin + ray.direction * surfaceHit.dist;
								float pmOut = max( abs( pmHp.x ) - pmGardenHalf.x, abs( pmHp.z ) - pmGardenHalf.y );
								float pmHz = ( 1.0 - exp( - max( surfaceHit.dist - pmOutHazeP.x, 0.0 ) * pmOutHazeP.y ) ) * pmOutHazeP.z * smoothstep( 0.5, 7.0, pmOut ) * pmOutHaze;
								vec3 pmH = state.throughputColor * pmHz * pmFogColor * vec3( 0.95, 0.985, 1.05 );
								gl_FragColor.rgb += pmH; pmFogAcc += pmH;
								state.throughputColor *= 1.0 - pmHz;
							}
						}`);
  // debug views (?pmdebug=n): 1 albedo, 2 shading normal, 3 emission, 4 roughness/metalness, 5 material id, 6 uv
  // 11. AOVs for the denoiser (MRT, averaged over samples by the same blending as the radiance):
  //     first-hit albedo, shading normal and view distance + per-sample luminance moments
  // 42. (2026-11-15, client: 照片 froze then 'WebGL 上下文丢失' in a foreground Edge) SINGLE-OUTPUT TRACER, DEFAULT ON (?pmsingle=0 =
  //     the old 5-target MRT program). ANGLE's D3D11 backend links a program's pixel shader for ONE output only and rebuilds it for the
  //     bound draw-buffer layout at the FIRST DRAW, synchronously on the GPU process main thread: for this program that is a full FXC
  //     compile (tools/single/mrtdraw.mjs, cold, Edge 157: first draw 46.1 s into 5 targets, 4 ms into 1; fxc alone 64 s) -> the whole
  //     browser freezes and Chromium's GPU watchdog (30 s of GPU-thread CPU time, armed only for a visible window; headless test pages
  //     never arm it) kills the GPU process: crash dump 11-15 00:09 'GpuWatchdogThread::DeliberatelyTerminateToRecoverFromHang'.
  //     Now the tracer writes ONE target per draw: pmAovPass 0 = the full path (radiance exact + mist AOV packed in .w), pmAovPass 1 =
  //     the same path up to the first-hit AOVs (same seed / strata = the same primary ray and hit, then break) packed into 4 floats;
  //     session.js (_singleRender) accumulates both into the unchanged 5-target accumulation with a small MRT program (its draw-time
  //     rebuild costs milliseconds). Packing (integers <= 2^24, exact in a float; stochastic rounding = unbiased averages):
  //     mist: 6-bit shared exponent + 3 x 6-bit mantissas (+ 2^24 flag when the sample's radiance alpha is 0); albedo 3 x 12 bit over
  //     [0, 4); normal octahedral 2 x 12 bit + its length 12 bit over [0, 2]; distance float. A dropped sample (40) writes -1 in .w of both = alpha 0 in all 5 targets.
  if (singleOn()) {
    s = `highp vec4 pmOutAlbedo; highp vec4 pmOutNormal; highp vec4 pmOutAux; highp vec4 pmOutFog;
uniform float pmAovPass;
uint pmHashU( uvec3 v ) { v = v * 1664525u + 1013904223u; v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y; v ^= v >> 16u; v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y; return v.x ^ v.y ^ v.z; }
float pmDith( uint k, uint salt ) { return float( pmHashU( uvec3( uvec2( gl_FragCoord.xy ), k * 8u + salt ) ) >> 8u ) * ( 1.0 / 16777216.0 ); }
float pmQ( float v, float maxV, float steps, float d ) { return min( floor( clamp( v, 0.0, maxV ) / maxV * steps + d ), steps ); }
float pmPackFog( vec3 f, bool a0Zero, uint k ) {
	f = max( f, vec3( 0.0 ) ); float m = max( f.r, max( f.g, f.b ) );
	float r = 0.0;
	if ( m > 1e-12 ) {
		float e = clamp( ceil( log2( m ) ), - 40.0, 23.0 ), sc = exp2( e );
		vec3 q = vec3( pmQ( f.r, sc, 63.0, pmDith( k, 1u ) ), pmQ( f.g, sc, 63.0, pmDith( k, 2u ) ), pmQ( f.b, sc, 63.0, pmDith( k, 3u ) ) );
		r = ( e + 40.0 ) * 262144.0 + q.r * 4096.0 + q.g * 64.0 + q.b;
	}
	return r + ( a0Zero ? 16777216.0 : 0.0 );
}
vec4 pmPackAov( vec3 alb, vec3 n, float z, uint k ) {
	vec3 a = vec3( pmQ( alb.r, 4.0, 4095.0, pmDith( k, 4u ) ), pmQ( alb.g, 4.0, 4095.0, pmDith( k, 5u ) ), pmQ( alb.b, 4.0, 4095.0, pmDith( k, 6u ) ) );
	float ql = pmQ( length( n ), 2.0, 4095.0, pmDith( k + 977u, 1u ) );   // the shading normal is not exactly unit: its length rides along
	n /= max( abs( n.x ) + abs( n.y ) + abs( n.z ), 1e-6 );
	vec2 o = n.z >= 0.0 ? n.xy : ( 1.0 - abs( n.yx ) ) * vec2( n.x >= 0.0 ? 1.0 : - 1.0, n.y >= 0.0 ? 1.0 : - 1.0 );
	o = o * 0.5 + 0.5;
	vec2 qo = vec2( pmQ( o.x, 1.0, 4095.0, pmDith( k, 7u ) ), pmQ( o.y, 1.0, 4095.0, pmDith( k, 0u ) ) );
	return vec4( a.r * 4096.0 + a.g, a.b * 4096.0 + qo.x, ql * 4096.0 + qo.y, z );
}
` + s;
  } else {
    s = `layout( location = 1 ) out highp vec4 pmOutAlbedo;
layout( location = 2 ) out highp vec4 pmOutNormal;
layout( location = 3 ) out highp vec4 pmOutAux;
layout( location = 4 ) out highp vec4 pmOutFog;
` + s;
  }
  s = rep(s, 'Ray ray = getCameraRay();', `Ray ray = getCameraRay();
					pmSnap = false; pmDirect = vec3( 0.0 ); pmPrevRough = 1.0;
					vec3 pmCamO = ray.origin;
					pmAovSet = false; pmAovA = vec3( 1.0 ); pmAovN = - ray.direction; pmAovZ = 1e4; pmFogAcc = vec3( 0.0 );`);
  s = rep(s, 'scatterRec = bsdfSample( - ray.direction, surf );', `if ( state.transmissiveRay && ! pmAovSet ) {
							pmAovSet = true; pmAovA = surf.color + surf.emission * 0.0; pmAovN = surf.normal;
							pmAovZ = distance( pmCamO, ray.origin + ray.direction * surfaceHit.dist );
							${singleOn() ? 'if ( pmAovPass > 0.5 ) break;   // (42) the AOV pass ends at the first-hit AOVs' : ''}
						}
						scatterRec = bsdfSample( - ray.direction, surf );`);
  s = rep(s, 'scatterRec = bsdfSample( - ray.direction, surf );', `#if defined( PM_DEBUG ) && PM_DEBUG > 0
						if ( state.transmissiveRay ) {
							#if PM_DEBUG == 1
							gl_FragColor = vec4( surf.color, 1.0 );
							#elif PM_DEBUG == 2
							gl_FragColor = vec4( surf.normal * 0.5 + 0.5, 1.0 );
							#elif PM_DEBUG == 3
							gl_FragColor = vec4( surf.emission, 1.0 );
							#elif PM_DEBUG == 4
							gl_FragColor = vec4( sqrt( surf.roughness ), surf.metalness, surf.transmission, 1.0 );
							#elif PM_DEBUG == 5
							gl_FragColor = vec4( fract( float( materialIndex ) * vec3( 0.1361, 0.3171, 0.7317 ) ), 1.0 );
							#else
							gl_FragColor = vec4( fract( textureSampleBarycoord( attributesArray, ATTR_UV, surfaceHit.barycoord, surfaceHit.faceIndices.xyz ).xy ), 0.0, 1.0 );
							#endif
							break;
						}
						#endif
						scatterRec = bsdfSample( - ray.direction, surf );`);
  // 7. firefly clamp on indirect contributions
  s = rep(s, 'gl_FragColor.rgb += directLightContribution( - ray.direction, surf, state, hitPoint );',
    `{
							pmOrgFront = stepRayOrigin( ray.origin, ray.direction, surf.faceNormal, surfaceHit.dist );
							pmOrgBack = stepRayOrigin( ray.origin, ray.direction, - surf.faceNormal, surfaceHit.dist );
							vec3 pmD = directLightContribution( - ray.direction, surf, state, hitPoint ); gl_FragColor.rgb += state.transmissiveRay ? pmD : pmClampL( pmD );
						}`);
  s = rep(s, 'gl_FragColor.rgb += ( surf.emission * state.throughputColor );',
    '{ vec3 pmE = surf.emission * state.throughputColor; gl_FragColor.rgb += state.transmissiveRay ? pmE : pmClampL( pmE ); }');
  // 9. ALPHA TEST INSIDE THE BVH TRAVERSAL: transparent texels of alpha-tested foliage are rejected as candidate
  //    hits, so a ray crossing a tree crown or a grass bed keeps traversing instead of restarting from the root
  //    for every leaf card (and no longer runs out of 'transmissive bounces' -> dark crowns). Materials are
  //    ordered [opaque | special | alpha-tested]; only indices >= pmAlphaStart pay for the texture lookup.
  s = rep(s, 'bool intersectTriangles(', 'bool pmAlphaReject( uvec3 face, vec3 bary );\n\nbool intersectTriangles(');
  s = rep(s, '&& localDist < minDistance', '&& localDist < minDistance && ! pmAlphaReject( indices, localBarycoord )');
  // 10. shadow rays: an opaque, shadow-casting, non-transmissive hit blocks immediately (skip the 47-texel material read)
  s = s.replace(/(\/\/ TODO: should we account for emissive surfaces here\?\s*uint materialIndex = uTexelFetch1D\( materialIndexAttribute, surfaceHit\.faceIndices\.x \)\.r;)/,
    '$1\n\t\t\t\tif ( float( materialIndex ) < pmSpecialStart - 0.5 ) { result = true; break; }');
  if (!s.includes('pmSpecialStart - 0.5 ) { result = true; break; }')) throw new Error('[photomode] shader anchor not found: attenuateHit material read');
  // 12. light selection by estimated contribution (intensity / distance², zero beyond the lamp's cutoff
  //     distance) instead of uniformly: at night most of the 15 lamps are far from (or cut off at) a given
  //     shading point, so uniform picking wasted most shadow rays.
  s = rep(s, 'uint l = uint( ruv.x * float( lightCount ) );', `uint l = 0u;
		{
			// pick by weight; the total (pmWSum) was summed by directLightContribution for this point.
			// pmLightSel = selection probability of the picked light
			pmLightSel = 0.0;
			if ( pmWSum > 0.0 ) {
				float u = ruv.x * pmWSum, acc = 0.0, wl = 0.0;
				l = lightCount - 1u;
				for ( uint i = 0u; i < lightCount; i ++ ) { float w = pmLightWeight( lights, i, rayOrigin ); acc += w; if ( u < acc ) { l = i; wl = w; break; } }
				if ( wl <= 0.0 ) wl = pmLightWeight( lights, l, rayOrigin );
				pmLightSel = wl / pmWSum;
			}
			pmPickL = l;
		}`);
  // 14. diffuse translucency: the library BSDF entry points are renamed and wrapped (NEE block above)
  s = rep(s, 'ScatterRecord bsdfSample( vec3 worldWo, SurfaceRecord surf ) {', 'ScatterRecord pmBsdfSampleLib( vec3 worldWo, SurfaceRecord surf ) {');
  s = rep(s, 'float bsdfResult( vec3 worldWo, vec3 worldWi, SurfaceRecord surf, inout vec3 color ) {', 'float pmBsdfResultLib( vec3 worldWo, vec3 worldWi, SurfaceRecord surf, inout vec3 color ) {');
  // 14b. (r6 fix 2, r6_pt_foliage V4: pink maple / grey bamboo) LEAF TINTS as the live leaves have them. Leaf-mode materials
  //     (pmTrans < 0: transmission 0, sheen 0) carry per-material data in material-texture fields they do not use
  //     (materials.js leafTints): attenuationColor = colour of the TRANSMITTED light (live: the library sheet-SSS colour,
  //     trees 0xe4f28c, plants 0xcef088: sky light through a red maple loses its blue -> crimson, not magenta; through
  //     bamboo -> saturated green, not grey); attenuationDistance stays Inf, so the library's medium attenuation is 1.
  //     sheenColor = BACK-FACE albedo factor B, sheenRoughness = 1 - D: a hit on the geometric back (surfaceHit.side < 0)
  //     shows mix( albedo, luma, D ) x B (live tree_mats.js undersides: 30 % desaturated x (1.1, 1.05, 0.66), plants
  //     x plUnder). Tree model (D > 0): back faces + PM_LEAF_RBACK roughness (live 'matte undersides' + 0.18) and a gloss
  //     floor PM_LEAF_RMIN (live Toksvig >= 0.62 beyond ~1 atlas texel per pixel; the traced leaves are flat-shaded with no
  //     normal atlas, so a 0.4 wet leaf mirrored the bright sky whole: the pale pink-white maple leaves). ?pmleaftint=0 = off.
  const lq = new URLSearchParams(globalThis.location?.search || '');
  const leafOn = lq.get('pmleaftint') !== '0';
  const lnum = (k, d) => { const v = parseFloat(lq.get(k)); return Number.isFinite(v) ? v : d; };
  const rMin = lnum('pmleafrough', 0.5).toFixed(3), rBack = lnum('pmleafrback', 0.18).toFixed(3);
  // r7 fix1 (P4c): the live underside tint (tree_mats.js: x 1.1 / 1.05 / 0.66, the leaf the camera sees) only colours the shaded
  // pixel; the live IBL / GI never sees it. Traced at EVERY back-face hit, it compounded inside the crown (light reaching a visible
  // leaf has crossed / bounced off undersides several times): red maple 8.0 deg vs live 4.3 (client_cam0_14 / corMaple film box),
  // ?pmleafback=0 (no underside tint at all) 5.1. ?pmleafback1=1: the tint on the camera's own hits only (A/B).
  const back1 = lq.get('pmleafback1') === '1';
  s = rep(s, 'surf.volumeParticle = false;', `surf.volumeParticle = false;
		pmTrans = textureSampleBarycoord( attributesArray, ATTR_NORMAL, surfaceHit.barycoord, surfaceHit.faceIndices.xyz ).w;
		pmLobeTint = vec3( 1.0 );
		/*@crownLeaf*/
		/*@underPt*/
		${leafOn ? `if ( pmTrans < 0.0 && material.sheen == 0.0 && material.transmission == 0.0 && max( material.sheenColor.r, max( material.sheenColor.g, material.sheenColor.b ) ) > 0.0 ) {
			pmLobeTint = max( material.attenuationColor, vec3( 0.0 ) );
			float pmD = clamp( 1.0 - material.sheenRoughness, 0.0, 1.0 );
			if ( surfaceHit.side < 0.0 ) {
				${back1 ? 'if ( pmCamHit ) ' : ''}albedo.rgb = mix( albedo.rgb, vec3( dot( albedo.rgb, vec3( 0.3, 0.55, 0.15 ) ) ), pmD ) * material.sheenColor;
				if ( pmD > 0.0 ) roughness = min( roughness + ${rBack}, 0.9 );
			}
			if ( pmD > 0.0 ) roughness = max( roughness, ${rMin} );
		}` : ''}`);
  s = rep(s, 'state.isShadowRay = scatterRec.specularPdf < rand( 4 );', `state.isShadowRay = scatterRec.specularPdf < rand( 4 );
						if ( pmTransBounce ) { state.transmissiveRay = false; state.accumulatedRoughness += 1.0; }`);
  s = rep(s, 'if ( ( isTransmissiveRay || isBelowSurface ) && state.transmissiveTraversals > 0 ) {', 'if ( ! pmTransBounce && ( isTransmissiveRay || isBelowSurface ) && state.transmissiveTraversals > 0 ) {');
  // 15. shadow rays and single-sided materials: the library lets a shadow ray pass a single-sided surface when it
  //     hits its FRONT (and blocks it at the back), the opposite of what camera / bounce rays do (they skip back
  //     faces). Made consistent: shadow rays skip back faces too (only the translucent sheets are single-sided).
  s = rep(s, 'material.side != 0.0 && surfaceHit.side == material.side', 'material.side != 0.0 && surfaceHit.side != material.side');
  // 16. MIS weights of BSDF-sampled hits on the environment / area lights use the selection probabilities of the
  //     NEE at the vertex the ray left (pmLastEnvP, pmWSum, pmLastP)
  s = rep(s, 'float misWeight = misHeuristic( scatterRec.pdf, lightRec.pdf / lightsDenom );',
    'float misWeight = misHeuristic( scatterRec.pdf, lightRec.pdf * ( 1.0 - pmLastEnvP ) * ( pmWSum > 0.0 ? pmLightWeight( lights.tex, i, pmLastP ) / pmWSum : 0.0 ) ) * ( lightRec.type == RECT_AREA_LIGHT_TYPE ? pmPortalK( pmPrevRough ) * ( pmIsFill( i ) ? 0.0 : 1.0 ) : 1.0 );');
  s = rep(s, 'envPdf /= lightsDenom;', 'envPdf *= pmLastEnvP;', true);
  // 17. thin lens with a focal PLANE (the library focuses on a sphere around the camera: the frame edges would
  //     focus in front of the subject); same convention as fx 'camera' (focus = view-space depth)
  s = rep(s, 'vec3 focalPoint = ray.origin + normalize( ray.direction ) * physicalCamera.focusDistance;',
    `vec3 pmFwd = normalize( - cameraWorldMatrix[ 2 ].xyz );
			vec3 focalPoint = ray.origin + normalize( ray.direction ) * ( physicalCamera.focusDistance / max( dot( normalize( ray.direction ), pmFwd ), 0.05 ) );
			pmPinO = ray.origin; pmPinD = normalize( ray.direction ); pmFocalP = focalPoint;`);
  s = rep(s, 'ray.origin += ( cameraWorldMatrix * vec4( apertureSample, 0.0, 0.0 ) ).xyz;',
    'pmApOff = ( cameraWorldMatrix * vec4( apertureSample, 0.0, 0.0 ) ).xyz;\n\t\t\tray.origin += pmApOff;');
  // 13. next-event estimation rewritten so the light branch and the environment branch share ONE shadow-ray
  //     traversal (the library inlined attenuateHit -> BVH traversal twice here: long HLSL compile, register
  //     pressure). Same random dimensions, pdfs and MIS weights as the library (+ the weighted light pick).
  {
    const a = s.indexOf('vec3 directLightContribution( vec3 worldWo, SurfaceRecord surf, RenderState state, vec3 rayOrigin ) {');
    const b = s.indexOf('#define SKIP_SURFACE 0');
    if (a < 0 || b < 0 || b < a) throw new Error('[photomode] shader anchor not found: directLightContribution');
    s = s.slice(0, a) + NEE + '\n\t#define SKIP_SURFACE 0' + s.slice(b + '#define SKIP_SURFACE 0'.length);
  }
  // 26. (r7 s2 W1) graded corridor fill: compiled in only when corGradeOn (markers are plain comments otherwise)
  {
    const on = corGradeOn(lq);
    const M = {
      '/*@corDecl*/': on ? COR_DECL : '',
      '/*@corW*/': on ? 'if ( c.a > 1.5 ) w *= pmCorGate;' : '',
      '/*@corFn*/': on ? COR_FN : '',
      '/*@corGate*/': on ? 'pmCorFt = 0.0; pmCorGate = pmCorGateAt( rayOrigin );' : '',
      '/*@corEmit*/': on ? '* pmCorEmit( rayOrigin, surf.normal )' : '',
      '/*@corTag*/': on ? 'pmCorFt = ft;' : '',
      // opaque surfaces only (lantern silk / sheets keep their colour, capped at the stage-1 level in pmCorEmit): desaturated response,
      // and an albedo-luminance cap (pale 望砖 / plaster / stone get at most the lift of a surface of albedo luminance pmCorK2.x)
      // fix1: PALE FLOOR - opaque surfaces of albedo luminance over pmCorK3.y..z get exactly the stage-1 response (A x the original
      // colour; F / pmCorFv carries the grade and the near-field cut): the day-time lantern silk (cream, 0.8 m over the panel) fell
      // below stage-1 under the cap (p95 97.7 -> 70.8, dull grey); 望砖 / plaster stay at the stage-1 level, never white
      '/*@corDesat*/': on ? `if ( pmCorFt > 1.5 && pmCorOn > 0.5 && pmTrans == 0.0 ) {
					float pmY = dot( surf.color, vec3( 0.2126, 0.7152, 0.0722 ) );
					vec3 pmC0 = sampleColor;
					sampleColor = mix( sampleColor, vec3( dot( sampleColor, vec3( 0.2126, 0.7152, 0.0722 ) ) )/*@corBrown*/, pmCorK.w );
					if ( pmCorK2.x > 0.0 ) sampleColor *= min( 1.0, pmCorK2.x / max( pmY, 1e-4 ) );
					if ( pmCorK3.x > 0.0 ) sampleColor = mix( sampleColor, pmC0 * ( pmCorK.x / max( pmCorFv, 1e-3 ) ), pmCorK3.x * smoothstep( pmCorK3.y, pmCorK3.z, pmY ) );
				}` : '',
    };
    for (const k in M) s = rep(s, k, M[k], true);
    // r7 s3 M4 (client A/B, not default): ?pmcorbrown=<k> desaturates the fill response toward a DARKER BROWN (luma x the albedo hue
    // mixed k of the way from grey, x .8) instead of grey: the corridor-facing column half 'deep chestnut' instead of milky grey-brown.
    // Compiled with the param present (any value); k per build from the corridor light tag 2 + 0.4 k (envlight.js)
    const cb = parseFloat(lq.get('pmcorbrown'));
    if (on && Number.isFinite(cb)) s = rep(s, '/*@corBrown*/', ` * mix( vec3( 1.0 ), surf.color / max( dot( surf.color, vec3( 0.2126, 0.7152, 0.0722 ) ), 1e-4 ), clamp( ( pmCorFt - 2.0 ) / 0.4, 0.0, 1.0 ) ) * ( pmCorFt > 2.001 ? 0.8 : 1.0 )`);
    else s = s.split('/*@corBrown*/').join('');
  }
  // 32. (r7 s3 M1, the client's "white wax" on the hall wood) HALL-FILL GATE, compiled only with ?pmfilldiff=hallgate (hallGateOn):
  //     envlight.js tags the hall-volume panels 3; at a shading point on the MAIN-HALL side of the study screen (x < PM_HG_X, or the
  //     screen's own hall face: x < PM_HG_X + 0.08 with the face looking into the hall) a tag-3 light is the tag-1 diffuse lift (NEE
  //     diffuse / translucency lobe, no MIS, BSDF-sampled hits add 0); everywhere else (the study, the desk) it stays a full-BSDF light
  //     with MIS (tag 0). The corridor grade's selection gate (26: c.a > 1.5) is limited to tag 2.
  if (hallGateOn(lq)) {
    // ?pmhallgatex=<x>: gate line override (client A/B M8: e.g. 0 = the study too, i.e. the fill gate extended over the desk room)
    const gxq = parseFloat(lq.get('pmhallgatex'));
    const gx = (Number.isFinite(gxq) ? gxq : HALL.center[0] + HALL.openings.studyScreen.xr - 0.03).toFixed(3);
    s = rep(s, 'float pmFillTag( uint i ) {', `float pmHgIn = 0.0, pmHgPick = 0.0;
	float pmHgTag( float t ) { return t > 3.99 ? 1.0 : t > 2.5 ? pmHgIn : t; }
	float pmHallSide( vec3 p, vec3 fn ) { return ( p.x < ${gx} || ( p.x < ${gx} + 0.08 && fn.x < - 0.5 ) ) ? 1.0 : 0.0; }
	float pmFillTag( uint i ) {`);
    // ?pmhgmis=1: the gated lift is sampled by ONE-SAMPLE MIS between the light's area sampling and cosine sampling of the shading
    // hemisphere (balance heuristic, diffuse lobe only, opaque points): area sampling alone of a room-sized panel ~3 m away (no MIS
    // partner: BSDF-sampled hits on it add 0) left the thin hall members noisy / speckled at 128 spp (v1 H1 vs B0); cosine samples
    // that miss the rectangle contribute 0. rand( 5 ) rescaled to the light branch picks the strategy, rand2( 7 ) (env branch only) the
    // cosine direction.
    const hgMis = waxParam(lq, 'pmhgmis') === '1';
    s = rep(s, 'float ft = pmFillTag( pmPickL ); fillL = ft > 0.5;', 'float ft = pmHgTag( pmFillTag( pmPickL ) ); pmHgPick = pmFillTag( pmPickL ) > 2.5 ? fract( pmFillTag( pmPickL ) ) : 0.0; fillL = ft > 0.5;' + (!hgMis ? '' : `
				if ( fillL && pmFillTag( pmPickL ) > 2.5 && pmTrans == 0.0 && pdf > 0.0 && lightRec.pdf > 0.0 ) {
					vec4 pmL0 = texelFetch1D( lights.tex, pmPickL * 6u ), pmL2 = texelFetch1D( lights.tex, pmPickL * 6u + 2u ), pmL3 = texelFetch1D( lights.tex, pmPickL * 6u + 3u );
					vec3 pmLn = normalize( cross( pmL2.xyz, pmL3.xyz ) );
					float pmSel = pdf / lightRec.pdf;
					vec3 pmN = surf.normal;
					if ( ( rand( 5 ) - pEnv ) / max( 1.0 - pEnv, 1e-5 ) < 0.5 ) {
						vec2 pmR = rand2( 7 );
						float pmPhi = 2.0 * PI * pmR.x, pmCt = sqrt( max( 1.0 - pmR.y, 0.0 ) ), pmSt = sqrt( pmR.y );
						vec3 pmT = normalize( abs( pmN.y ) < 0.99 ? cross( pmN, vec3( 0.0, 1.0, 0.0 ) ) : cross( pmN, vec3( 1.0, 0.0, 0.0 ) ) );
						vec3 pmB = cross( pmN, pmT );
						vec3 pmD = normalize( pmT * ( cos( pmPhi ) * pmSt ) + pmB * ( sin( pmPhi ) * pmSt ) + pmN * pmCt );
						float pmDn = dot( pmD, pmLn );
						float pmTh = dot( pmL0.xyz - rayOrigin, pmLn ) / ( abs( pmDn ) > 1e-6 ? pmDn : 1e-6 );
						vec3 pmH = rayOrigin + pmD * pmTh - pmL0.xyz;
						bool pmHit = pmTh > 0.0 && pmDn > 1e-4 && abs( dot( pmH, pmL2.xyz ) ) <= 0.5 * dot( pmL2.xyz, pmL2.xyz ) && abs( dot( pmH, pmL3.xyz ) ) <= 0.5 * dot( pmL3.xyz, pmL3.xyz );
						dir = pmD; dist = pmHit ? pmTh : 1.0;
						pdf = pmHit ? pmSel * ( 0.5 * pmTh * pmTh / ( pmL3.w * pmDn ) + 0.5 * max( dot( pmD, pmN ), 0.0 ) / PI ) : 0.0;
					} else {
						pdf = pmSel * ( 0.5 * lightRec.pdf + 0.5 * max( dot( dir, pmN ), 0.0 ) / PI );
					}
				}`));
    s = rep(s, 'pmWSum = wl; pmLastEnvP = pEnv; pmLastP = rayOrigin;', 'pmWSum = wl; pmLastEnvP = pEnv; pmLastP = rayOrigin; pmHgIn = pmHallSide( rayOrigin, surf.faceNormal ); pmHgPick = 0.0;');
    // ?pmhgdesat=<s>: the gated hall lift's diffuse response of OPAQUE surfaces desaturated (mix( c, luma c, s )), like the corridor's
    // W1 neutral fill: without the specular film the chestnut walls / furniture compound the warm fill into a saturated orange-red
    // (s3_hallWall wall r/g 4.4 vs RT 1.7)
    // ?pmhgdesat=<s>: s (carried in the light tag = 3 + s, envlight.js) desaturates the gated lift's response of ARCHITECTURAL wood only
    // (hall frames / panels / lattice: materials.js flags them with iridescenceThicknessRange[1] = 401; iridescence is 0, the thickness
    // only feeds a zero-weight term): the dark lacquered walls go grey-brown like RT, the honey furniture (ih_*) keeps its colour. v1 F1
    // showed an albedo-luminance ramp cannot separate them (furniture ~.04 vs walls ~.02 linear).
    s = rep(s, 'float roughness = material.roughness;', 'float roughness = material.roughness;\n\t\tpmArch = material.iridescenceThicknessMaximum > 400.5 ? 1.0 : 0.0;');
    s = rep(s, 'uniform sampler2DArray textures;', 'uniform sampler2DArray textures;\n\tfloat pmArch = 0.0;');
    s = rep(s, 'if ( matPdf > 0.0 && all( greaterThanEqual( sampleColor, vec3( 0.0 ) ) ) ) {', `if ( pmHgPick > 0.0 && fillL && pmTrans == 0.0 && pmArch > 0.5 ) sampleColor = mix( sampleColor, vec3( dot( sampleColor, vec3( 0.2126, 0.7152, 0.0722 ) ) ), pmHgPick );
				if ( matPdf > 0.0 && all( greaterThanEqual( sampleColor, vec3( 0.0 ) ) ) ) {`);
    s = rep(s, '* ( pmIsFill( i ) ? 0.0 : 1.0 )', '* ( pmHgTag( pmFillTag( i ) ) > 0.5 ? 0.0 : 1.0 )');
    if (s.includes('if ( c.a > 1.5 ) w *= pmCorGate;')) s = rep(s, 'if ( c.a > 1.5 ) w *= pmCorGate;', 'if ( c.a > 1.5 && c.a < 2.5 ) w *= pmCorGate;', true);
  }
  // 33. (r7 s3 M3 / M5) wood grain (see the header)
  {
    const W = woodGrainOf(lq);
    if (W) {
      const kr = '( - material.iridescenceThicknessMinimum - 1.0 )', kw = '1.0';
      s = rep(s, 'roughness *= pmTex( vec3( uvPrime.xy, material.roughnessMap ) ).g;', `pmWoodRo = pmTex( vec3( uvPrime.xy, material.roughnessMap ) );
			roughness *= pmWoodRo.g;
			if ( material.iridescenceThicknessMinimum < - 0.5 ) roughness *= 1.0 + ${kr} * ( 1.0 - pmWoodRo.a );`);
      s = rep(s, 'float roughness = material.roughness;', 'float roughness = material.roughness;\n\t\tpmWoodRo = vec4( 0.5, 1.0, 0.5, 1.0 );');
      s = rep(s, 'texNormal.xy *= material.normalScale;', `texNormal.xy *= material.normalScale;
				if ( material.iridescenceThicknessMinimum < - 0.5 ) texNormal.xy -= ${kw} * 0.25 * ( pmWoodRo.rb - 0.5 );`);
      s = rep(s, 'clearcoatRoughness *= pmTex( vec3( uvPrime.xy, material.clearcoatRoughnessMap ) ).g;', `{ vec4 pmCc = pmTex( vec3( uvPrime.xy, material.clearcoatRoughnessMap ) );
			clearcoatRoughness *= material.iridescenceThicknessMinimum < - 0.5 ? 1.0 + ${kr} * ( 1.0 - pmCc.a ) : pmCc.g; }`);
      s = rep(s, 'texNormal.xy *= material.clearcoatNormalScale;', `texNormal.xy *= material.clearcoatNormalScale;
				if ( material.iridescenceThicknessMinimum < - 0.5 ) texNormal.xy -= ${kw} * 0.25 * ( pmWoodRo.rb - 0.5 );`);
      s = rep(s, 'uniform sampler2DArray textures;', 'uniform sampler2DArray textures;\n\tvec4 pmWoodRo = vec4( 0.5, 1.0, 0.5, 1.0 );');
    }
  }
  // 34. hooks for r7_s3_water (see the header): W7 fog in-scatter on indirect segments, W11 shore band
  if (lq.has('pmfogind')) {
    s = rep(s, 'vec3 pmF = state.throughputColor * ( 1.0 - pmT ) * pmFogColor;', 'vec3 pmF = state.throughputColor * ( 1.0 - pmT ) * pmFogColor * ( ( state.firstRay || state.transmissiveRay ) ? 1.0 : pmFogInd );');
    s = rep(s, 'uniform vec3 pmFogParams;', 'uniform float pmFogInd;\n\tuniform vec3 pmFogParams;');
  }
  s = rep(s, 'scatterRec = bsdfSample( - ray.direction, surf );', SHORE_HIT_GLSL + '\n\t\t\t\t\t\tscatterRec = bsdfSample( - ray.direction, surf );');
  s = rep(s, 'uniform sampler2DArray textures;', 'uniform sampler2DArray textures;\n#ifdef PM_SHORE\n\tuniform vec4 pmShore;\n\tuniform vec4 pmShoreB;\n#endif');
  // 35. (r7 s3 M4) per-hit grime (see the header / deperfpt.js)
  {
    const gOn = dpOn(dpParam(lq, 'pmdpgrime')), lOn = dpOn(dpParam(lq, 'pmdplitter')), wOn = dpOn(dpParam(lq, 'pmdpwall')), eOn = dpEdgeCompiled(lq);
    if (gOn || lOn || wOn || eOn) s = rep(s, 'float pmFogT( vec3 o, vec3 d, float dist ) {', PM_GRIME_HELPERS + (eOn ? PM_EDGE_HELPERS : '') + '\n\tfloat pmFogT( vec3 o, vec3 d, float dist ) {');
    // 37. (#8) per-hit EDGE first (RT: EDGE before GRIME), and the gates: flagged stand-ins carry crease distances in those halves
    if (eOn) {
      s = rep(s, 'metalness *= pmUVX.z;', 'metalness = ( material.iridescenceIor > 1.9999 && material.emissiveIntensity == 0.0 ) ? 0.0 : metalness * pmUVX.z;');
      s = rep(s, 'pmTrans = textureSampleBarycoord( attributesArray, ATTR_NORMAL, surfaceHit.barycoord, surfaceHit.faceIndices.xyz ).w;',
        'pmTrans = ( material.iridescenceIor > 1.9999 && material.emissiveIntensity == 0.0 ) ? 0.0 : textureSampleBarycoord( attributesArray, ATTR_NORMAL, surfaceHit.barycoord, surfaceHit.faceIndices.xyz ).w;');
      s = rep(s, 'scatterRec = bsdfSample( - ray.direction, surf );', PM_EDGE_GLSL + '\n\t\t\t\t\t\tscatterRec = bsdfSample( - ray.direction, surf );');
    }
    if (gOn || lOn) s = rep(s, 'scatterRec = bsdfSample( - ray.direction, surf );', (lOn ? '#define PM_DP_LITTER\n' : '') + PM_GRIME_GLSL + '\n\t\t\t\t\t\tscatterRec = bsdfSample( - ray.direction, surf );');
    if (wOn) s = rep(s, 'scatterRec = bsdfSample( - ray.direction, surf );', PM_WALL_GLSL + '\n\t\t\t\t\t\tscatterRec = bsdfSample( - ray.direction, surf );');
  }
  // 39. (parity #11 moss de-tiling) see the header; compiled only with ?pmmossdetile=1 in the page URL
  if (mossDetileOn(lq)) {
    s = rep(s, 'float pmFogT( vec3 o, vec3 d, float dist ) {', MOSS_DETILE_HELPERS + '\n\tfloat pmFogT( vec3 o, vec3 d, float dist ) {');
    s = rep(s, 'if ( state.transmissiveRay && ! pmAovSet ) {', MOSS_DETILE_GLSL + '\n\t\t\t\t\t\tif ( state.transmissiveRay && ! pmAovSet ) {');
  }
  // 38. (parity #2 g_hillSW wet treads) see the header; compiled only with ?pmdpwetn / ?pmdpwetenv in the page URL
  if (dpWetCompiled(lq)) {
    s = rep(s, 'uniform EquirectHdrInfo envMapInfo;', `vec2 pmLobeK = vec2( 1.0 );   // (38) bsdfEval lobe weights (specular, diffuse): only around a wet top's env NEE / escape ratio
	vec3 pmWetLobe = vec3( 1.0 );   // (38) (k_n, k_spec, k_diff) of the current hit
	bool pmWetHit = false;
	float pmWetSun = 1.0;   // (38 S) sun specular weight at the current wet hit
	float pmEscK = 1.0;   // (38) env weight of the ray that left the last scattering hit
	uniform EquirectHdrInfo envMapInfo;`);
    s = rep(s, 'dpdf = diffuseEval( wo, wi, halfVector, surf, color );', 'dpdf = diffuseEval( wo, wi, halfVector, surf, color ); color *= pmLobeK.y;');
    s = rep(s, 'spdf = specularEval( wo, wi, getHalfVector( wi, wo ), surf, outColor );', 'spdf = specularEval( wo, wi, getHalfVector( wi, wo ), surf, outColor ); outColor *= pmLobeK.x;');
    s = rep(s, 'color = color * ( 1.0 - surf.clearcoat * F ) + fClearcoat * surf.clearcoat * wi.z;', 'color = color * ( 1.0 - surf.clearcoat * F ) + fClearcoat * surf.clearcoat * wi.z * pmLobeK.x;');
    s = rep(s, 'texNormal.xy *= material.normalScale;', `texNormal.xy *= material.normalScale;
				if ( material.iridescenceThicknessMaximum < 99.5 && surfaceHit.faceNormal.y * surfaceHit.side > 0.7 ) texNormal.xy *= clamp( floor( material.iridescenceThicknessMaximum - 10.0 + 1e-3 ) / 20.0, 0.0, 2.0 );   // (38 A)`);
    s = rep(s, 'vec3 pmD = directLightContribution( - ray.direction, surf, state, hitPoint );', `vec3 pmD = directLightContribution( - ray.direction, surf, state, hitPoint ); pmLobeK = vec2( 1.0 );`);   // (38 C) lobe reset after the env NEE
    s = rep(s, 'deltaLight = lightRec.type == SPOT_LIGHT_TYPE || lightRec.type == DIR_LIGHT_TYPE || lightRec.type == POINT_LIGHT_TYPE;', 'deltaLight = lightRec.type == SPOT_LIGHT_TYPE || lightRec.type == DIR_LIGHT_TYPE || lightRec.type == POINT_LIGHT_TYPE;\n\t\t\tif ( pmWetHit && lightRec.type == DIR_LIGHT_TYPE && pmWetSun != 1.0 ) pmLobeK = vec2( pmWetSun, 1.0 );   // (38 S) sun specular at a wet top');
    s = rep(s, 'pdf = envPdf * pEnv;', 'pdf = envPdf * pEnv;\n\t\t\tif ( pmWetHit ) pmLobeK = pmWetLobe.yz;   // (38 C) env NEE at a wet top: lobe-weighted BSDF, reset after the call');
    s = rep(s, 'state.isShadowRay = scatterRec.specularPdf < rand( 4 );', `pmWetHit = material.iridescenceThicknessMaximum < 99.5 && surf.faceNormal.y * surfaceHit.side > 0.7;   // (38 C) detected HERE: the library scatters before its NEE
							if ( pmWetHit ) { float pmM = material.iridescenceThicknessMinimum - 1.0; float pmKd = floor( pmM / 1000.0 + 1e-3 ); pmWetLobe = vec3( 1.0, ( pmM - pmKd * 1000.0 ) / 100.0, pmKd / 100.0 ); float pmT = material.iridescenceThicknessMaximum - 10.0; pmWetSun = ( pmT - floor( pmT + 1e-3 ) ) * 10.0; } else { pmWetLobe = vec3( 1.0 ); pmWetSun = 1.0; }
						pmEscK = 1.0;   // (38 C) env weight if this sampled ray escapes: lobe-weighted / plain BSDF of its direction
						if ( pmWetHit && ( pmWetLobe.y != 1.0 || pmWetLobe.z != 1.0 ) ) { vec3 pmC0, pmC1; pmLobeK = vec2( 1.0 ); bsdfResult( - ray.direction, scatterRec.direction, surf, pmC0 ); pmLobeK = pmWetLobe.yz; bsdfResult( - ray.direction, scatterRec.direction, surf, pmC1 ); pmLobeK = vec2( 1.0 ); pmEscK = luminance( pmC1 ) / max( luminance( pmC0 ), 1e-8 ); }
						state.isShadowRay = scatterRec.specularPdf < rand( 4 );`);
    s = rep(s, 'gl_FragColor.rgb += environmentIntensity * envColor * state.throughputColor * misWeight;', 'gl_FragColor.rgb += environmentIntensity * envColor * state.throughputColor * misWeight * pmEscK;');
    // (38 G) 2026-11-10 grazing fade of k_spec (parity v1_graze bisect): env specular weight -> mix( 1, k_spec, smoothstep( lo, hi, |n_geo . v| ) )
    {
      const gq = lq.get('pmdpwetgz') ?? WETGZ_DEFAULT ?? '0', g = String(gq).split(',').map(parseFloat);
      if (g.length >= 2 && Number.isFinite(g[0]) && Number.isFinite(g[1]) && g[0] >= 0 && g[1] > g[0]) {
        s = rep(s, 'pmWetSun = ( pmT - floor( pmT + 1e-3 ) ) * 10.0; } else {', `pmWetSun = ( pmT - floor( pmT + 1e-3 ) ) * 10.0; pmWetLobe.y = mix( 1.0, pmWetLobe.y, smoothstep( ${g[0].toFixed(3)}, ${g[1].toFixed(3)}, abs( dot( surf.faceNormal, ray.direction ) ) ) ); /* (38 G) grazing fade */ } else {`);
      }
    }
  }
  // 36. (r7 s3 deperf, parity #15 / water W9, CLIENT OPT-IN) ?pmhalosh=<k> in [0, 1]: the lamp halo keeps k of the mist in-scatter
  //     under shelter (built-in .1, pmSheltered). The hallFront top lantern hangs under the eave: ring glow 15.5 vs RT 33 (water
  //     tools/halo.py) while the open side lanterns match RT, so a global ?pmscatter lift would over-brighten those. Compiled only with
  //     the param in the URL (the client dislikes bloom halos: never a default).
  {
    const hs = parseFloat(lq.get('pmhalosh') ?? '');
    if (Number.isFinite(hs) && hs >= 0 && hs <= 1) s = rep(s, 'float sFog = pmFogParams.x * exp( - max( pmFogParams.y, 1e-4 ) * max( x.y, - 1.0 ) ) * ( 1.0 - 0.9 * sh );',
      `float sFog = pmFogParams.x * exp( - max( pmFogParams.y, 1e-4 ) * max( x.y, - 1.0 ) ) * ( 1.0 - ${(1 - hs).toFixed(3)} * sh );`);
  }
  // 27. (r7 s2, W3d OPT-IN, client choice) CROWN INTERIOR LIFT: the live view lifts tree-crown interiors with its ambient probes; the
  //     tracer traces full occlusion (crown cores crushed black vs RT). ?pmcrownlift=<k>: a SKY-light (environment NEE) shadow ray
  //     that leaves a TREE-LEAF vertex passes other tree leaves (opaque alpha texels, leaf mode with the tree model: materials.js
  //     leafTints D > 0) with NEUTRAL transmittance k per crossing (?pmcrowntint=<t> mixes in the leaf hue normalised to max channel 1,
  //     so no channel ever gains; the old luminance-1 hue amplified red ~1.75x per leaf at k .9: flat saturated cores): the core gets k^n of
  //     the sky the outer leaves see (n = leaves crossed), a depth-graded, soft lift like crown AO; the sun, lamps, bounce paths,
  //     the ground under the trees and every non-leaf vertex are unchanged. Compiled in only with ?pmcrownlift > 0 (default off:
  //     the shader is byte-identical in behaviour); uniform pmCrownLift (session opt.crownLift, setParams({ crownLift })).
  {
    const ck = parseFloat(lq.get('pmcrownlift'));
    const on = Number.isFinite(ck) ? ck > 0 : CROWN_DEFAULT;   // r7 s3: default ON (client decision 2026-11-03)
    const tpp = (lq.get('pmtrans') || '').split(',').map(parseFloat), tRef = Math.min(0.7, (Number.isFinite(tpp[0]) ? tpp[0] : 0.35) * 1.6);   // = materials.js leafPrm of the maple (transl 1.6)
    const ct = Math.max(0, Math.min(1, parseFloat(lq.get('pmcrowntint')) || 0));   // r7s2 a3: the luma-normalised tint (red gain ~1.95 per leaf) blew the cores to flat saturated red -> per-channel <= k, neutral by default
    // fix1 (verifier: k 1 lifted the OUTER / shade side of the hill crown too - flatter, lime - while the client maple core stayed at 14.7):
    // (1) crown DEPTH limit: a crossing farther than pmCrown.z (?pmcrownd, m) from the shading point blocks as before, so rays that go
    //     through the whole crown (the shade side's view of the sky behind the tree) stay dark = the crown-level shading is kept; only
    //     leaves within D of the point (its own leaf cluster / the core's last metre) transmit; (2) the SUN may pass too (pmCrown.y,
    //     ?pmcrownsun: the live sun leaks 32 % into all shade, crown cores included); (3) a transmitted sample is DIFFUSE-ONLY with MIS
    //     weight 1 (no BSDF-sampled counterpart: the old lift was MIS-halved and could add leaf glints); pmCrown.w (?pmcrownb) scales
    //     the transmitted samples once (1 = physical-style transmittance only).
    // (4) DEPTH WEIGHT by the live crown AO per vertex (trees/tree_mats.js tlC.w / leafAO, the RT crown-depth term): convert.js writes
    //     2 + AO into the emission-mask channel of non-emissive tree leaves (surf, requested fix1); weight = 1 - smoothstep(lo, hi, AO)
    //     (pmCrown2.y .. .x: outer leaves AO ~1 get nothing, cores get the lift); without that channel the weight is pmCrown2.z
    // (6) fix1 resume: LEAF-COLOUR gate (pmCrown3, ?pmcrownal=lo,hi; 0 = off): weight x (1 - smoothstep(lo, hi, luma(albedo) / max
    //     channel)) at the shading leaf. A red crown's traced interior light is red-filtered (luma-dim), while RT's probe ambient is
    //     neutral, so the PT-vs-RT deficit is the red / orange crowns' only (client maple core 9.6 vs RT 17.2; the GREEN maple on the
    //     hill, same species and translucency, is already over RT: 87.6 vs 84.9, and (5) cannot tell them apart). Red maple ~.36,
    //     green maple / willow / ginkgo ~.7.
    s = rep(s, '/*@crownDecl*/', on ? `uniform vec4 pmCrown;   // env k per leaf, sun k per leaf, crown depth D (m), boost
	uniform vec4 pmCrown2;  // AO hi, AO lo, weight without AO data, species exponent p
	uniform vec4 pmCrown3;  // leaf-colour gate: luma share lo, hi, on
	float pmShK = 0.0;
	float pmLeafPt = 0.0;
	float pmLeafW = 1.0;
	bool pmSunL = false;
	bool pmCrossed = false;` : '', true);
    s = rep(s, '/*@crownSun*/', on ? 'pmSunL = lightRec.type == DIR_LIGHT_TYPE;' : '', true);
    s = rep(s, '/*@crownSet*/', on ? 'pmCrossed = false; pmShK = pmLeafPt > 0.5 && pmLeafW > 0.0 ? ( useEnv ? pmCrown.x : pmSunL ? pmCrown.y : 0.0 ) : 0.0;' : '', true);
    s = rep(s, '/*@crownReset*/', on ? 'pmShK = 0.0; pmSunL = false;' : '', true);
    s = rep(s, '/*@crownDiff*/', on ? '|| pmCrossed' : '', true);
    s = rep(s, '/*@crownLeaf*/', on ? `pmLeafPt = ( pmTrans < 0.0 && material.sheen == 0.0 && material.transmission == 0.0 && material.sheenRoughness < 0.9999 && max( material.sheenColor.r, max( material.sheenColor.g, material.sheenColor.b ) ) > 0.0 ) ? 1.0 : 0.0;
		pmLeafW = 1.0;
		if ( pmLeafPt > 0.5 ) { float pmEmA = textureSampleBarycoord( attributesArray, ATTR_UV, surfaceHit.barycoord, surfaceHit.faceIndices.xyz ).w; pmLeafW = pmEmA > 1.99 ? 1.0 - smoothstep( pmCrown2.y, pmCrown2.x, pmEmA - 2.0 ) : pmCrown2.z;
			if ( pmCrown3.z > 0.5 ) { float pmAm = max( albedo.r, max( albedo.g, albedo.b ) ); pmLeafW *= 1.0 - smoothstep( pmCrown3.x, pmCrown3.y, dot( albedo.rgb, vec3( 0.3, 0.55, 0.15 ) ) / max( pmAm, 1e-3 ) ); } }` : '', true);
    if (on) s = rep(s, 'float transmissionFactor = ( 1.0 - metalness ) * transmission;', `float transmissionFactor = ( 1.0 - metalness ) * transmission;
				if ( pmShK > 0.0 && alphaTest != 0.0 && albedo.a >= alphaTest && material.sheen == 0.0 && material.transmission == 0.0 && material.sheenRoughness < 0.9999
					&& max( material.sheenColor.r, max( material.sheenColor.g, material.sheenColor.b ) ) > 0.0
					&& textureSampleBarycoord( attributesArray, ATTR_NORMAL, surfaceHit.barycoord, surfaceHit.faceIndices.xyz ).w < 0.0 ) {
					if ( totalDist > pmCrown.z ) { result = true; break; }
					vec3 pmHue = albedo.rgb / max( max( albedo.r, max( albedo.g, albedo.b ) ), 1e-3 );
					// (5) the crossed leaf passes k x (its traced translucency / the maple's)^p (pmCrown2.w): the live per-species translucency
					// (trees/species.js 0.3 pine .. 1.6 maple) as the leaf's transmittance - the thin red maple passes light, the waxy /
					// dense crowns (hill, overview, willow at its W6 .6) barely do
					float pmTw = abs( textureSampleBarycoord( attributesArray, ATTR_NORMAL, surfaceHit.barycoord, surfaceHit.faceIndices.xyz ).w );
					color *= pmShK * pow( clamp( pmTw / ${tRef.toFixed(4)}, 1e-3, 1.0 ), pmCrown2.w ) * mix( vec3( 1.0 ), pmHue, ${ct.toFixed(3)} );
					if ( ! pmCrossed ) { color *= pmCrown.w * pmLeafW; pmCrossed = true; }
					if ( max( color.r, max( color.g, color.b ) ) < 0.004 ) { result = true; break; }
					continue;
				}`);
  }
  // 23. (r7) camera-visible sky (also through glass / paper) into the mist AOV: the display then shows it x fogK = at the
  //     live sky radiance instead of x exComp (session.js SourceShader)
  s = rep(s, 'gl_FragColor.rgb += sampleBackground( ray.direction, rand2( 2 ) ) * state.throughputColor;',
    `{ vec3 pmBg = sampleBackground( ray.direction, rand2( 2 ) ) * state.throughputColor; gl_FragColor.rgb += pmBg; if ( pmSkyFog > 0.5 ) pmFogAcc += pmBg; }`);
  // 22. calibrated lens: CoC radius at the pinhole depth <= pmDofCap (see header)
  //     compiled only with the PM_DOFCAP define (session.js sets it when the cap is on: one more BVH traversal per sample)
  s = rep(s, 'for ( int i = 0; i < bounces; i ++ ) {', `#if defined( PM_DOFCAP ) && FEATURE_DOF
					if ( pmDofCap > 0.0 && physicalCamera.bokehSize > 0.001 ) {   // 1e-4 mm = session "no DOF"
						Ray pmPr; pmPr.origin = pmPinO; pmPr.direction = pmPinD;
						SurfaceHit pmPh;
						int pmPt = traceScene( pmPr, state.fogMaterial, pmPh );
						vec3 pmFw = normalize( - cameraWorldMatrix[ 2 ].xyz );
						float pmS = pmPt != NO_HIT ? max( dot( pmPinO + pmPinD * pmPh.dist - cameraWorldMatrix[ 3 ].xyz, pmFw ), 0.05 ) : 2000.0;
						float pmFpx = 0.5 * resolution.y / max( invProjectionMatrix[ 1 ][ 1 ], 1e-4 );
						float pmC = 0.5 * physicalCamera.bokehSize * 1e-3 * pmFpx * abs( 1.0 / max( physicalCamera.focusDistance, 0.01 ) - 1.0 / pmS );
						float pmCap = pmDofCap * resolution.y / 1440.0;
						float pmK = pmC > pmCap ? pmCap / pmC : 1.0;
						if ( ( pmDofSide > 0.5 && pmDofSide < 1.5 && pmS > physicalCamera.focusDistance ) || ( pmDofSide > 1.5 && pmS < physicalCamera.focusDistance ) ) pmK = 1.0;
						ray.origin = pmPinO + pmApOff * pmK;
						ray.direction = normalize( pmFocalP - ray.origin );
					}
					#endif
					for ( int i = 0; i < bounces; i ++ ) {`);
  // 21. firefly clamp: snapshot of the radiance gathered before the first opaque scatter's successors
  s = rep(s, 'state.firstRay = i == 0 && state.transmissiveTraversals == transmissiveBounces;', `state.firstRay = i == 0 && state.transmissiveTraversals == transmissiveBounces;
						pmCamHit = state.firstRay;`);
  s = rep(s, 'state.depth ++;', `state.depth ++;
						if ( ! pmSnap && ! state.transmissiveRay ) { pmSnap = true; pmDirect = gl_FragColor.rgb; }`);
  // 8. NaN / Inf guard: one bad sample would poison the running average of a pixel forever
  s = rep(s, 'gl_FragColor.a *= opacity;', `if ( any( isnan( gl_FragColor.rgb ) ) || any( isinf( gl_FragColor.rgb ) ) ) gl_FragColor.rgb = vec3( 0.0 );
					if ( pmSnap && pmFFClamp > 0.0 ) {   // r7 (21) firefly clamp of the indirect part
						vec3 pmInd = max( gl_FragColor.rgb - pmDirect, vec3( 0.0 ) );
						float pmIL = dot( pmInd, vec3( 0.2126, 0.7152, 0.0722 ) );
						if ( pmIL > pmFFClamp ) gl_FragColor.rgb = min( gl_FragColor.rgb, pmDirect ) + pmInd * ( pmFFClamp / pmIL );
					}
					gl_FragColor.rgb = min( gl_FragColor.rgb, vec3( 64.0 ) );
					gl_FragColor.a *= opacity;
					{
						float pmL = dot( gl_FragColor.rgb, vec3( 0.2126, 0.7152, 0.0722 ) );
						pmOutAlbedo = vec4( pmAovA, opacity );
						pmOutNormal = vec4( pmAovN, opacity );
						pmOutAux = vec4( pmAovZ, pmL, pmL * pmL, opacity );
						pmOutFog = vec4( min( pmFogAcc, vec3( 64.0 ) ), opacity );
					}`);
  // 29. (r7 s2, surf request 00:31Z, W2 moss perf) SHADOW RAYS SKIP NON-SHADOW-CASTING ALPHA-CLASS MATERIALS INSIDE THE TRAVERSAL:
  //     attenuateHit 'continue's on every hit with castShadow false (the W2 moss shells since surf made them non-casting) = one
  //     full traceScene from the root per crossed shell (+16-20 % render, and it can exhaust 'traversals'). pmShadowSkip =
  //     state.isShadowRay for the duration of attenuateHit; pmAlphaReject then rejects alpha-class hits whose material has
  //     castShadow false (MaterialsTexture texel 14 .g) as candidate hits = the library's 'continue' without the restart / budget.
  //     Only alpha-class (index >= pmAlphaStart) materials with castShadow false are touched. ?pmshadowskip=0 = old behaviour.
  if (lq.get('pmshadowskip') !== '0') {
    s = rep(s, 'bool pmAlphaReject( uvec3 face, vec3 bary );\n\nbool intersectTriangles(', 'bool pmShadowSkip = false;\nbool pmAlphaReject( uvec3 face, vec3 bary );\n\nbool intersectTriangles(');
    s = rep(s, 'if ( float( mi ) < pmAlphaStart - 0.5 ) return false;\n\t\tuint base = mi * uint( MATERIAL_PIXELS );',
      'if ( float( mi ) < pmAlphaStart - 0.5 ) return false;\n\t\tuint base = mi * uint( MATERIAL_PIXELS );\n\t\tif ( pmShadowSkip && texelFetch1D( materials, base + 14u ).g < 0.5 ) return true;');
    s = rep(s, 'bool isShadowRay = state.isShadowRay;', 'bool isShadowRay = state.isShadowRay;\n\t\tpmShadowSkip = isShadowRay;');
    const re = /(sobolBounceIndex = originalBounceIndex;)(\s*return result;)/;
    if (!re.test(s)) throw new Error('[photomode] shader anchor not found: attenuateHit return (29)');
    s = s.replace(re, '$1\n\t\tpmShadowSkip = false;$2');
  }
  // 31. (r7 s2 cleanup, L1 / W3: the client's "bare ground" under bamboo / shrubs) UNDERSTOREY TRANSPORT. The floor, the culms and the
  //     inner leaves under the bamboo / shrub canopies are near-black in PT where RT's probes light them (westCourt under-bamboo p50 14.5
  //     vs RT 37.9; plant-side tints changed nothing: it is transport). An ENVIRONMENT-NEE shadow ray that leaves an understorey
  //     RECEIVER (session.js class bits in MaterialsTexture texel 14 .b, above the library's 1 / 2 / 4 bits: value >> 3 = 1 ground
  //     (terrain / moss / litter / bake tiles), 2 culm / stem, 4 plant leaves (bamboo, shrubs, ground plants, banana)) passes the OPAQUE
  //     texels of crossable understorey leaves (8: bamboo leaves, shrubs, banana; 16: tree leaves, only with pmUnder.w = ?pmundertree=1)
  //     with neutral transmittance k each. The crossing is taken INSIDE the BVH traversal (pmAlphaReject: the product of k over every
  //     crossed leaf is order-independent, so one traversal, no restart from the root); when the product falls below pmUnder.z the leaf
  //     is a normal hit (= blocked). A crossed sample is DIFFUSE-ONLY with MIS weight 1 (the BSDF-sampled ray in that direction hits the
  //     leaf, so nothing is counted twice; no specular = no leaf glint) and x the receiver class weight (pmUnder2). Grass ('ground') is
  //     a receiver, never an occluder (every lawn would lift: the G1 milky-lawn complaint); the sun (pmUnder.y, ?pmundersun), lamps,
  //     fills and bounce / camera rays are unchanged. Compiled in only with ?pmunderlift=<k> > 0 (UNDER_DEFAULT: see below).
  {
    const on = underOn(lq);
    const M = {
      '/*@underDecl*/': on ? `uniform vec4 pmUnder;    // env k per crossed leaf, sun k per crossed leaf, transmittance cutoff, tree leaves crossable (> .5)
	uniform vec4 pmUnder2;   // receiver weights: ground, culm / stem, plant leaves, (unused)
	float pmUnderPt = 0.0;   // receiver weight of the current shading point (0 = not a receiver)
	float pmUnderK = 0.0;    // per-crossing transmittance of the shadow ray in flight (0 = off)
	float pmUnderT = 1.0;    // transmittance accumulated by that shadow ray
	bool pmUnderSun = false;` : '',
      '/*@underReject*/': on ? `if ( pmUnderK > 0.0 && a >= pmThr ) {
			int pmCl = int( texelFetch1D( materials, base + 14u ).b ) >> 3;
			if ( ( pmCl & 8 ) != 0 || ( ( pmCl & 16 ) != 0 && pmUnder.w > 0.5 ) ) { pmUnderT *= pmUnderK; if ( pmUnderT >= pmUnder.z ) return true; }
		}` : '',
      '/*@underPt*/': on ? `{ uint pmMi = uTexelFetch1D( materialIndexAttribute, surfaceHit.faceIndices.x ).r;
			int pmCl = int( texelFetch1D( materials, pmMi * uint( MATERIAL_PIXELS ) + 14u ).b ) >> 3;
			pmUnderPt = ( pmCl & 1 ) != 0 ? pmUnder2.x : ( pmCl & 2 ) != 0 ? pmUnder2.y : ( pmCl & 4 ) != 0 ? pmUnder2.z : 0.0; }` : '',
      '/*@underSun*/': on ? 'pmUnderSun = lightRec.type == DIR_LIGHT_TYPE;' : '',
      '/*@underSet*/': on ? 'pmUnderT = 1.0; pmUnderK = pmUnderPt > 0.0 ? ( useEnv ? pmUnder.x : pmUnderSun ? pmUnder.y : 0.0 ) : 0.0;' : '',
      '/*@underPost*/': on ? 'bool pmUx = pmUnderT < 0.9999; if ( pmUx ) attenuatedColor *= pmUnderT * pmUnderPt;' : '',
      '/*@underDiff*/': on ? '|| pmUx' : '',
      '/*@underReset*/': on ? 'pmUnderK = 0.0; pmUnderT = 1.0; pmUnderSun = false;' : '',
    };
    for (const k in M) s = rep(s, k, M[k], true);
    if (on) {   // the traversal flag must be off for every other ray: cleared on attenuateHit's single return
      const re2 = /(sobolBounceIndex = originalBounceIndex;)((?:\s*pmShadowSkip = false;)?\s*return result;)/;
      if (!re2.test(s)) throw new Error('[photomode] shader anchor not found: attenuateHit return (31)');
      s = s.replace(re2, '$1\n\t\tpmUnderK = 0.0;$2');
    }
  }
  // 40. (2026-11-06, planner + parity, BSOD #6 / #7 safety) HARD ITERATION CAPS: every unbounded or data-bounded loop of the traced program
  //     gets an absolute cap; a hit sets pmAbort, every loop exits, and the pixel writes vec4( 0 ) to ALL outputs: alpha 0 under the
  //     session's NormalBlending accumulation (pt.alpha false, material.opacity = 1 / (samples + 1)) keeps the previous value = the sample
  //     is skipped exactly. Normal pixels never reach a cap (identical output). ?pmabortviz=1 (compile-time): magenta at aborted pixels.
  {
    s = rep(s, '#define TRI_INTERSECT_EPSILON 1e-5', `#define TRI_INTERSECT_EPSILON 1e-5
bool pmAbort = false;   // (40) a loop cap fired: the whole sample is dropped
int pmLoopIt = 0;
#ifndef PM_BVH_MAX_ITER
#define PM_BVH_MAX_ITER 16384
#endif`);
    s = rep(s, 'while ( pointer > - 1 && pointer < BVH_STACK_DEPTH ) {', `int pmBvhIt = 0;
	while ( pointer > - 1 && pointer < BVH_STACK_DEPTH && ! pmAbort ) {
		if ( ++ pmBvhIt > PM_BVH_MAX_ITER ) { pmAbort = true; found = false; break; }   // (40)`);
    s = rep(s, 'for ( int i = 0; i < bounces; i ++ ) {', `for ( int i = 0; i < bounces; i ++ ) {
						if ( pmAbort || ++ pmLoopIt > bounces + transmissiveBounces + 8 ) { pmAbort = true; break; }   // (40)`);
    s = rep(s, 'int hitType = traceScene( ray, state.fogMaterial, surfaceHit );', 'int hitType = traceScene( ray, state.fogMaterial, surfaceHit );\n\t\t\t\t\t\tif ( pmAbort ) break;   // (40)');
    s = rep(s, 'for ( int i = 0; i < traversals; i ++ ) {', `int pmAtIt = 0;
		for ( int i = 0; i < traversals; i ++ ) {
			if ( pmAbort || ++ pmAtIt > traversals + transmissiveBounces + 8 ) { pmAbort = true; break; }   // (40)`);
    s = rep(s, 'int hitType = traceScene( ray, fogMaterial, surfaceHit );', 'int hitType = traceScene( ray, fogMaterial, surfaceHit );\n\t\t\tif ( pmAbort ) break;   // (40)');
    s = rep(s, 'for ( uint i = 0u; i < lights.count; i ++ )', 'for ( uint i = 0u; i < min( lights.count, 1024u ); i ++ )', true);
    s = rep(s, 'for ( uint i = 0u; i < lightCount; i ++ )', 'for ( uint i = 0u; i < min( lightCount, 1024u ); i ++ )', true);
    s = rep(s, 'for ( uint i = i0; i < i1; i ++ )', 'for ( uint i = i0; i < min( i1, i0 + 1024u ); i ++ )', true);
    const viz = lq.get('pmabortviz') === '1';
    s = rep(s, 'pmOutFog = vec4( min( pmFogAcc, vec3( 64.0 ) ), opacity );', `pmOutFog = vec4( min( pmFogAcc, vec3( 64.0 ) ), opacity );
						if ( pmAbort ) {   // (40) ${viz ? 'DIAGNOSTIC ?pmabortviz: magenta at the aborted pixel' : 'drop the sample: alpha 0 everywhere = the accumulation keeps its previous value'}
							${viz ? 'gl_FragColor = vec4( 1.0, 0.0, 1.0, opacity );' : 'gl_FragColor = vec4( 0.0 ); pmOutAlbedo = vec4( 0.0 ); pmOutNormal = vec4( 0.0 ); pmOutAux = vec4( 0.0 ); pmOutFog = vec4( 0.0 );'}
						}`);
    // (42) single-output tracer: the one target of this pass (declarations at 11 / 42; session.js _singleRender unpacks)
    if (singleOn(lq)) {
      s = rep(s, '#if DEBUG_MODE == 1', `{   // (42)
						uint pmK = uint( seed );
						bool pmDrop = pmAbort${viz ? ' && false' : ''};
						if ( pmAovPass > 0.5 ) gl_FragColor = pmDrop ? vec4( 0.0, 0.0, 0.0, - 1.0 ) : pmPackAov( pmAovA, pmAovN, pmAovZ, pmK );
						else gl_FragColor = pmDrop ? vec4( 0.0, 0.0, 0.0, - 1.0 ) : vec4( gl_FragColor.rgb, pmPackFog( min( pmFogAcc, vec3( 64.0 ) ), gl_FragColor.a < 0.5, pmK ) );
					}
					#if DEBUG_MODE == 1`);
    }
  }
  // 41. (2026-11-09, GROUND step 1: fine specular must survive in PHOTOS) ?pmffspec=1[,R,H] (compile-time, DEFAULT OFF): patch 21
  //     clamps everything after the camera path's first opaque scatter, so a glossy grain's own one-bounce reflection of the sky / sun lobe
  //     is clamped like a caustic. With the switch, a first opaque scatter that is a near-mirror sample on a glossy surface (roughness < R,
  //     sin(half-vector angle) < H) defers the clamp snapshot by ONE scatter: the reflected sky / mirror image stays unclamped, diffuse ->
  //     specular -> light caustics stay clamped. Runtime gate: uniform pmFFSpec (unset = 0 = old behaviour), 1 for photos only (session.js).
  {
    const fq = lq.get('pmffspec');
    if (fq && fq !== '0') {
      const a = fq.split(',').map(parseFloat);
      const R = Number.isFinite(a[1]) ? a[1] : 0.5, H = Number.isFinite(a[2]) ? a[2] : 0.2;
      const f = (v) => (Number.isInteger(v) ? v.toFixed(1) : String(v));
      s = rep(s, 'uniform float pmFFClamp;', 'uniform float pmFFSpec;   // (41) 1 = photos: a first-scatter mirror sample defers the clamp snapshot once\n\tuniform float pmFFClamp;');
      s = rep(s, 'vec3 pmDirect; bool pmSnap;', 'vec3 pmDirect; bool pmSnap; bool pmDefer;');
      s = rep(s, 'pmSnap = false; pmDirect = vec3( 0.0 ); pmPrevRough = 1.0;', 'pmSnap = false; pmDirect = vec3( 0.0 ); pmPrevRough = 1.0; pmDefer = false;');
      s = rep(s, 'if ( ! pmSnap && ! state.transmissiveRay ) { pmSnap = true; pmDirect = gl_FragColor.rgb; }',
        'if ( ! pmSnap && ! state.transmissiveRay ) { if ( pmDefer ) pmDefer = false; else { pmSnap = true; pmDirect = gl_FragColor.rgb; } }   // (41)');
      s = rep(s, 'sin( acosApprox( dot( halfVector, surf.clearcoatNormal ) ) )\n\t\t\t\t\t\t\t);', `sin( acosApprox( dot( halfVector, surf.clearcoatNormal ) ) )
							);
							if ( state.transmissiveRay && ! pmSnap && pmFFSpec > 0.5 ) pmDefer = surf.roughness < ${f(R)} && sin( acosApprox( dot( halfVector, surf.normal ) ) ) < ${f(H)};   // (41)`);
    }
  }
  // 42. (2026-11-09, GROUND step 2: parity groundpt.js + matint's layer stack) PER-HIT GROUND MATERIAL HOOK, compiled only when
  //     groundPtOn(lq) (?pmgroundpt=1 and a successful groundPtPrepare) - otherwise the program is unchanged. (a) one sampler unit freed for
  //     pmGAB: the env marginal + conditional weights in ONE packed texture pmEnvPk (pmEnvPackInstall); (b) PM_GROUND_GLSL before main;
  //     (c) after getSurfaceRecord, stand-ins with attenuationDistance = 4096 + 8 kind + cls call pmGroundHit (perceptual roughness in /
  //     out; roughness^2, filteredRoughness and the normal frames rebuilt); (d) sunK on the sun NEE, aoK (diffuse-weighted) on the sky NEE
  //     and the bounce throughput.
  if (groundPtOn(lq) && PM_GROUND_GLSL) {
    // ANGLE / SwiftShader keep EVERY sampler member of a used struct uniform active: drop the two weight samplers from the struct itself
    // (three.js binds struct uniforms per member name, so the library's marginalWeights / conditionalWeights fields are simply unbound)
    s = rep(s, `struct EquirectHdrInfo {

		sampler2D marginalWeights;
		sampler2D conditionalWeights;
		sampler2D map;`, `struct EquirectHdrInfo {

		sampler2D map;   // (42) marginal / conditional weights: packed in pmEnvPk`);
    s = rep(s, 'float v = texture2D( envMapInfo.marginalWeights, vec2( r.x, 0.0 ) ).x;', 'float v = pmEnvMarg( r.x );   // (42) packed env weights');
    s = rep(s, 'float u = texture2D( envMapInfo.conditionalWeights, vec2( r.y, v ) ).x;', 'float u = texture2D( pmEnvPk, vec2( r.y, pmEnvCondV( v ) ) ).x;   // (42)');
    s = rep(s, 'uniform EquirectHdrInfo envMapInfo;', `uniform EquirectHdrInfo envMapInfo;
	uniform sampler2D pmEnvPk;   // (42) rows 0..H-1 = the W x H conditional weights, row H = the H-texel marginal (pmEnvPackInstall)
	float pmEnvMarg( float x ) {
		int H = textureSize( pmEnvPk, 0 ).y - 1;
		float t = x * float( H ) - 0.5, fl = floor( t );
		int i0 = clamp( int( fl ), 0, H - 1 ), i1 = clamp( int( fl ) + 1, 0, H - 1 );
		return mix( texelFetch( pmEnvPk, ivec2( i0, H ), 0 ).x, texelFetch( pmEnvPk, ivec2( i1, H ), 0 ).x, t - fl );
	}
	float pmEnvCondV( float v ) { float H = float( textureSize( pmEnvPk, 0 ).y - 1 ); return clamp( v * H, 0.5, H - 0.5 ) / ( H + 1.0 ); }
	bool pmGHit = false; float pmGSunK = 1.0; float pmGAoK = 1.0;   // (42) ground hook state of the current hit`);
    s = rep(s, 'void main() {', PM_GROUND_GLSL + '\nvoid main() {');
    {
      const a = s.indexOf(') == SKIP_SURFACE');
      const c = a < 0 ? -1 : s.indexOf('continue;\n\n\t\t\t\t\t\t}', a);
      if (c < 0) throw new Error('[photomode] (42) hook anchor not found');
      const at = c + 'continue;\n\n\t\t\t\t\t\t}'.length;
      s = s.slice(0, at) + `
						// (42) GROUND hook (parity groundpt.js): terrain stand-ins / junction classes by the attenuationDistance sentinel
						pmGHit = false; pmGSunK = 1.0; pmGAoK = 1.0;
						if ( material.attenuationDistance > 4095.5 && material.attenuationDistance < 4111.5 ) {
							int pmGk = int( material.attenuationDistance - 4095.5 );
							int pmGkind = pmGk / 8; int pmGcls = pmGk - 8 * pmGkind;
							vec3 pmGP = ray.origin + ray.direction * surfaceHit.dist;
							vec2 pmGuv0 = textureSampleBarycoord( attributesArray, ATTR_UV, surfaceHit.barycoord, surfaceHit.faceIndices.xyz ).xy;
							vec2 pmGuv = ( material.mapTransform * vec3( pmGuv0, 1.0 ) ).xy;
							float pmGpix = max( ( state.firstRay ? 2.0 * invProjectionMatrix[ 1 ][ 1 ] / resolution.y : 0.004 ) * surfaceHit.dist, 1e-5 );
							float pmGr = sqrt( surf.roughness );
							pmGroundHit( surf.color, pmGr, surf.normal, pmGP, surf.faceNormal, pmGuv, material.map, material.sheenColorMap, material.sheenRoughnessMap,
								ray.direction, i, state.firstRay, pmGpix, pmGkind, pmGcls, pmGSunK, pmGAoK );
							pmGr = clamp( pmGr, 0.02, 1.0 );
							surf.roughness = pmGr * pmGr;
							surf.filteredRoughness = applyFilteredGlossy( surf.roughness, state.accumulatedRoughness );
							surf.normal = normalize( surf.normal );
							surf.normalBasis = getBasisFromNormal( surf.normal );
							surf.normalInvBasis = inverse( surf.normalBasis );
							pmGHit = true;
						}` + s.slice(at);
    }
    s = rep(s, 'result = attenuatedColor * emission * state.throughputColor * sampleColor * w / pdf;', `result = attenuatedColor * emission * state.throughputColor * sampleColor * w / pdf;
					if ( pmGHit ) {   // (42) D4: sun self-shadow / diffuse-weighted cavity AO on the sky
						if ( useEnv && pmGAoK != 1.0 ) {
							vec3 pmGd; pmBsdfDiffuse( worldWo, dir, surf, pmGd );
							float pmGs = clamp( dot( pmGd, vec3( 0.2126, 0.7152, 0.0722 ) ) / max( dot( sampleColor, vec3( 0.2126, 0.7152, 0.0722 ) ), 1e-8 ), 0.0, 1.0 );
							result *= mix( 1.0, pmGAoK, pmGs );
						} else if ( pmSunL ) result *= pmGSunK;
					}`);
    s = rep(s, 'state.throughputColor *= scatterRec.color / scatterRec.pdf;', `if ( pmGHit && pmGAoK != 1.0 ) state.throughputColor *= mix( 1.0, pmGAoK, clamp( 1.0 - scatterRec.specularPdf / max( scatterRec.pdf, 1e-8 ), 0.0, 1.0 ) );   // (42) D4
						state.throughputColor *= scatterRec.color / scatterRec.pdf;`);
  }
  // 43. (2026-11-10, GROUND V2 water film) on prepared ?pmgroundpt pages: pmGroundHit's film outputs drive the library CLEARCOAT lobe per
  //     hit (coverage, perceptual roughness -> alpha + filtered, film normal + bases) at IOR 1.33 via the per-hit global pmCoatIor (the
  //     library hard-codes 1.5 in clearcoatEval and F0 .04 in getLobeWeights; 1.5 = unchanged elsewhere). Patch 41 also defers the clamp
  //     snapshot for a near-mirror coat sample at a film hit.
  if (groundPtOn(lq) && PM_GROUND_GLSL) {
    s = rep(s, 'bool pmGHit = false; float pmGSunK = 1.0; float pmGAoK = 1.0;', 'bool pmGHit = false; float pmGSunK = 1.0; float pmGAoK = 1.0; float pmCoatIor = 1.5;   // (43) per-hit coat IOR');
    s = rep(s, '\t\tfloat ior = 1.5;\n\t\tfloat f0 = iorRatioToF0( ior );', '\t\tfloat ior = pmCoatIor;   // (43) was 1.5\n\t\tfloat f0 = iorRatioToF0( ior );');
    s = rep(s, 'clearcoatWeight = surf.clearcoat * schlickFresnel( clearcoatWo.z, 0.04 );', 'clearcoatWeight = surf.clearcoat * schlickFresnel( clearcoatWo.z, iorRatioToF0( pmCoatIor ) );   // (43) was F0 .04');
    s = rep(s, 'pmGHit = false; pmGSunK = 1.0; pmGAoK = 1.0;\n', 'pmGHit = false; pmGSunK = 1.0; pmGAoK = 1.0; pmCoatIor = 1.5;   // (43)\n');
    s = rep(s, '\t\t\t\t\t\t\tfloat pmGr = sqrt( surf.roughness );\n', '\t\t\t\t\t\t\tfloat pmGr = sqrt( surf.roughness );\n\t\t\t\t\t\t\tvec2 pmGFilm = vec2( 0.0 ); vec3 pmGFilmN = surf.normal;   // (43) film outputs\n');
    s = rep(s, 'ray.direction, i, state.firstRay, pmGpix, pmGkind, pmGcls, pmGSunK, pmGAoK );', 'ray.direction, i, state.firstRay, pmGpix, pmGkind, pmGcls, pmGSunK, pmGAoK, pmGFilm, pmGFilmN );');
    s = rep(s, '\t\t\t\t\t\t\tpmGHit = true;\n', `							if ( pmGFilm.x > 0.0 ) {   // (43) the water film = the library clearcoat lobe at IOR 1.33
								float pmGcr = clamp( pmGFilm.y, 0.02, 1.0 );
								surf.clearcoat = clamp( pmGFilm.x, 0.0, 1.0 );
								surf.clearcoatRoughness = pmGcr * pmGcr;
								surf.filteredClearcoatRoughness = applyFilteredGlossy( surf.clearcoatRoughness, state.accumulatedRoughness );
								surf.clearcoatNormal = normalize( pmGFilmN );
								surf.clearcoatBasis = getBasisFromNormal( surf.clearcoatNormal );
								surf.clearcoatInvBasis = inverse( surf.clearcoatBasis );
								pmCoatIor = 1.33;
							}
							pmGHit = true;
`);
    const fq = lq.get('pmffspec');
    if (fq && fq !== '0') {
      const a = fq.split(',').map(parseFloat);
      const H = Number.isFinite(a[2]) ? a[2] : 0.2;
      const f = (v) => (Number.isInteger(v) ? v.toFixed(1) : String(v));
      const re = /(pmDefer = surf\.roughness < [^;]*;)(   \/\/ \(41\))/;
      if (!re.test(s)) throw new Error('[photomode] (43) patch-41 anchor not found');
      s = s.replace(re, `$1 if ( state.transmissiveRay && ! pmSnap && pmFFSpec > 0.5 && pmGHit && surf.clearcoat > 0.0 && sin( acosApprox( dot( halfVector, surf.clearcoatNormal ) ) ) < ${f(H)} ) pmDefer = true;   // (43) coat glint$2`);
    }
  }
  return s;
}

/** (42) GROUND step 2: keep the packed env weights texture (pmEnvPk) current - session.js calls this ONCE per tracer material when
 *  groundPtOn() (it wraps envMapInfo.updateFrom). Rows 0..H-1 = the library's W x H conditional weights, row H = its H-texel marginal
 *  (half floats, linear filtering, clamp to edge: the GLSL reproduces both lookups). Frees one sampler unit for pmGAB. */
export function pmEnvPackInstall(mat) {
  const info = mat?.envMapInfo;
  if (!info || info.__pmEnvPk) { if (info?.__pmEnvPk && mat.uniforms) mat.uniforms.pmEnvPk = { value: info.__pmEnvPk }; return info?.__pmEnvPk || null; }
  const T = THREE_G42;
  const tex = new T.DataTexture(new Uint16Array(4), 2, 2, T.RedFormat, T.HalfFloatType);
  tex.minFilter = tex.magFilter = T.LinearFilter; tex.wrapS = tex.wrapT = T.ClampToEdgeWrapping; tex.generateMipmaps = false; tex.needsUpdate = true;
  const pack = () => {
    const C = info.conditionalWeights?.image, M = info.marginalWeights?.image;
    if (!C?.data || !M?.data) return;
    const W = C.width, H = C.height, d = new Uint16Array(W * (H + 1));
    d.set(C.data.subarray(0, W * H));
    d.set(M.data.subarray(0, Math.min(M.width, W)), W * H);
    tex.image = { width: W, height: H + 1, data: d }; tex.needsUpdate = true;
  };
  const up = info.updateFrom.bind(info);
  info.updateFrom = (...a) => { const r = up(...a); pack(); return r; };
  pack();
  info.__pmEnvPk = tex;
  if (mat.uniforms) mat.uniforms.pmEnvPk = { value: tex };
  return tex;
}
