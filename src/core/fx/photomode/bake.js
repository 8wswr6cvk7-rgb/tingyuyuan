// photomode/bake.js — top-down capture of materials the tracer cannot evaluate (terrain splat on texture
// arrays + vertex masks, procedural pebble mosaic). The REAL-TIME shader (all module + library patches,
// current wetness / puddles) renders the baked meshes from above with an orthographic camera into three
// layers per tile, written straight into the tracer's 2048² texture array:
//   albedo = diffuseColor (after every patch), orm = (1, roughnessFactor, metalnessFactor),
//   normal = perturbed normal in the tangent frame the tracer will build from the tile UVs.
// Fine tiles (~17 m, ~8 mm/texel) cover the garden; one coarse tile covers the outer terrain.
// r5 OVERLAY: ground-cover instances the scene diet dropped (far lawn / mondo grass / litter tufts) are rendered
// into the albedo and ORM layers on top of the terrain (same real-time shader, alpha test kept), so the far ground
// keeps the grass colour and coverage pattern while only the near tufts stay real geometry. The normal layer keeps
// the terrain's own normal.
import * as THREE from 'three';
import { puddleOpts } from './puddles.js';
import { waterOpts } from './water.js';
import { truncateAtLighting, gpuTimed } from './capture.js';

const MARGIN = 1.5;
const BAKE_S3_DEFAULT = true;   // r7 s3 parity: pebble relief S3 (deperf d4 S3; client yes 11-05), ON since 2026-11-05 17:33Z; ?pmbakes3=0 = old court mosaic (nmos .35, rmos .35, AO 1)
const BAKE_WATER_DEFAULT = true;   // r7 s3 parity #9: see planBake (bakeWaterOn); ON since 11-05 01:22Z (fresh-page 512 guards passed, NOTES)
const GROUND_DEFAULT = true;   // r7 s2 (see planBake): stage-2 bake ON since 2026-10-30 23:45Z after a1-a4 (?pmground=0 = stage-1 bake exactly)
const SOIL_DEF = '0.99,0.85,7,12';   // r7_s2_final_touch 11-03 (verifier r7v_s2_ground_5 W2 / W4 / W5a, ab1 @128): the ROUGHNESS half of the soil trim only (albedo x .99 = no darkening, roughness floor .85 on near wet bare soil / mud / gravel, faded 7 -> 12 m): removes the g_gardenia fireflies / white puddle-rim glints / pale flecks the revert brought back, without the albedo trim's g_stepping shaded-soil blotch. ?pmbakesoil=0 = verify-5 state. Before: REVERT PASS 11-02 (verifier r7v_s2_ground_4 W4: the trim darkened g_stepping's shaded near soil below BEFORE): soil trim OFF by default again (= fix-2 / verify-3 state). Opt-in (client choice): ?pmbakesoil=0.5,0.85,7,12 = the cleanup G1 default (wet bare soil albedo x .5, roughness floor .85, within 7 -> 12 m of the shot camera(s))

const MOSK_DEF = 1.45;   // r7_s2_final_touch 11-03: court-mosaic albedo gain in the camera bands of a PHOTO (see BO.mosK). A/B @128 (shots/r7/s2/final/ab2, g_pebbleCourt): k 1 / 1.15 / 1.25 / 1.35 -> gain 1.97 / 1.91 / 1.80 / 1.72 (stage 1 1.76), slab 87.2 / 85.3 / 83.2 / 80.7 (BEFORE 79.3), mosaic display ~unchanged (88, the meter takes it back), pebbles identical by eye. ?pmbakemosk=1 = verify-5 state

export function planBake(ctx) {
  const tiles = [];
  const meshes = [];
  const G = ctx.layout?.GARDEN || { minX: -28, maxX: 28, minZ: -22, maxZ: 22 };
  let fine = null, coarseIndex = -1, nx = 0, nz = 0, ymin = -5, ymax = 10;

  function makeTile(x0, z0, sx, sz, margin) {
    const ax0 = x0 - margin, az0 = z0 - margin, w = sx + 2 * margin, h = sz + 2 * margin;
    const cam = new THREE.OrthographicCamera(-w / 2, w / 2, h / 2, -h / 2, 0.1, ymax - ymin + 20);
    cam.position.set(ax0 + w / 2, ymax + 10, az0 + h / 2);
    cam.up.set(0, 0, -1);
    cam.lookAt(ax0 + w / 2, ymin, az0 + h / 2);
    cam.updateMatrixWorld(true); cam.updateProjectionMatrix();
    // affine world (x,z) -> uv from the camera's own matrices
    const pv = new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    const P = (x, z) => { const v = new THREE.Vector3(x, 0, z).applyMatrix4(pv); return [v.x * 0.5 + 0.5, v.y * 0.5 + 0.5]; };
    const o = P(0, 0), ex = P(1, 0), ez = P(0, 1);
    const aff = [ex[0] - o[0], ez[0] - o[0], o[0], ex[1] - o[1], ez[1] - o[1], o[1]];
    const mk = (name) => { const t = new THREE.Texture(); t.name = name; t.userData.pmBig = true; return t; };
    const tile = { x0, z0, sx, sz, ax0, az0, w, h, cam, aff, texAlbedo: mk('pm_tile_albedo'), texOrm: mk('pm_tile_orm'), texNormal: mk('pm_tile_normal') };
    const idx = tiles.length;
    tile.texAlbedo.userData.pmRender = (r, rt, layer) => renderTile(r, rt, layer, idx, 0);
    tile.texOrm.userData.pmRender = (r, rt, layer) => renderTile(r, rt, layer, idx, 1);
    tile.texNormal.userData.pmRender = (r, rt, layer) => renderTile(r, rt, layer, idx, 2);
    // r7 s3 GROUND (?pmgroundpt): the height range of the GROUND HEIGHT mode (10, step 3). The step-2 INPUT tiles are made for the
    // camera-band layer sets only (setup(), after planCamTiles): fixed / small / coarse tiles keep the bake as today.
    if (BO.groundpt) tile.hY = [ymin - 1, ymax + 1];
    tiles.push(tile);
    return tile;
  }

  // ---------------------------------------------------------------- r7 s2 bake options (URL, read per build: in-page rebuild A/B)
  // Defines the live renderer never sets (src/modules/terrain/ground.js #ifdef PM_BAKE_*): the real-time programs are unchanged.
  //   ?pmbakermin=<r>  ORM roughness floor of every baked surface (W5a: terrain / mosaic puddles near-mirror the overcast sky). 0.02 = old
  //   ?pmbakepud=0     old terrain puddle (albedo x0.45, roughness 0.04, flat normal, full frozen ripple); else pmbakepuda / pmbakepudr /
  //                    pmbakepudn / pmbakerip (wet albedo factor, film roughness, share of the ground relief kept, ripple scale)
  //   ?pmbakefp=0      old moss-cushion relief gate (fwidth: 0 at the 10 mm bake texel); default forced on (W4)
  //   ?pmbakeao=<k>    albedo x AO^k of the terrain / mosaic cavity AO (tAO / mAO, applied after lighting live: never captured). 0 = old
  // DEV GATE: the stage-2 defaults ship only after r7_s2_pt_ground's first A/B (until then every switch defaults to stage 1;
  // ?pmground=1 turns all of them on, single switches override either way)
  const P = ctx.params || new URLSearchParams();
  const ON = P.get('pmground') === '1' || (GROUND_DEFAULT && P.get('pmground') !== '0');
  const num = (k, d) => { const v = parseFloat(P.get(k)); return Number.isFinite(v) ? v : d; };
  const flag = (k) => (P.has(k) ? P.get(k) !== '0' : ON);
  // r7 s3 parity #9 (11-04): the bake's water legs (W3b floor absorption, W11 baked shore band) follow the photo's water default
  // (water.js waterOpts: WATER_DEFAULT true since 06:16Z). Before, they switched on only with 'pmwater' in the params, so a plain client
  // page traced the new water WITHOUT them (the water session's specs always set pmwater). ?pmbakewater=1 / 0 forces it; the default
  // (BAKE_WATER_DEFAULT) flips to true only after the fresh-page 512 guards pass (announced on NOTES).
  const bakeWaterOn = P.has('pmwater') ? P.get('pmwater') !== '0' : ((P.has('pmbakewater') ? P.get('pmbakewater') !== '0' : BAKE_WATER_DEFAULT) && waterOpts(P).on);
  const PO = puddleOpts(P);   // r7 s3 water W5: real puddle planes on -> the film under them goes matte (?pmpuddleground)
  const S3 = ON && (P.has('pmbakes3') ? P.get('pmbakes3') !== '0' : BAKE_S3_DEFAULT);   // r7 s3 parity: pebble relief S3 (court mosaic)
  const BO = {
    mesoNoAO: ctx.pmGround ? !!(ctx.pmGround.on && ctx.pmGround.patch) : P.get('pmgroundpt') === '1' && !!P.get('gtarget') && P.get('gtarget') !== '0' && P.get('gtdisp') !== '0',   // r7 s3 GROUND V1: this build has a displaced patch -> MT_MESO_NOAO on its captures
    groundpt: ctx.pmGround ? !!ctx.pmGround.on : P.get('pmgroundpt') === '1',   // r7 s3 GROUND step 2 / 3 (parity, DEFAULT OFF): extra tiles I1 / I2 / T / H (makeTile, modes 7-10)
    rmin: Math.min(0.5, Math.max(0.02, num('pmbakermin', ON ? 0.15 : 0.02))),
    // fix1 (verifier r7v_s2_ground_1 W5a): wet albedo factor 0.45 -> 0.6 (the d07 puddle band read as a dark smudge, mean -5.4 vs RT)
    pudFloor: PO.on && P.get('pmbakepudfloor') !== '0',   // puddle planes on -> the baked floor under them = matint's wet substrate (PM_BAKE_PUD_FLOOR), no film paint
    pud: flag('pmbakepud'), pudA: num('pmbakepuda', 0.6), pudR: num('pmbakepudr', PO.on && PO.ground > 0 ? PO.ground : 0.16), pudN: num('pmbakepudn', 0.5), rip: num('pmbakerip', 0.35),
    fp: flag('pmbakefp'), fpg: P.get('pmbakefpg') !== '0', fpK: Math.max(0.3, num('pmbakefpk', 1.3)), ao: Math.max(0, num('pmbakeao', ON ? 1 : 0)),
    // r7 s3 parity S3: cavity-AO exponent of the court MOSAIC only (mAO); terrain tAO keeps ao. An explicit ?pmbakeao also sets the mosaic (deperf d4 specs)
    aoMos: Math.max(0, num('pmbakeaomos', num('pmbakeao', S3 ? 1.6 : ON ? 1 : 0))),
    // W9 overlay (dropped ground-cover tufts painted into the tiles): roughness floor of the tuft pixels (live 0.3 = a satin
    // sheen on the far lawn; the tracer's leaves use a 0.5 floor) and a softened FUZZ normal (tuft normal mixed toward up by
    // ovFuzz) instead of the bare terrain normal; ovAO = albedo x (1 - ovAO) at tuft pixels (tuft self-shadowing). 0 = old
    ovRough: Math.max(0, num('pmovrough', ON ? 0.5 : 0)), ovFuzz: Math.max(0, Math.min(1, num('pmovfuzz', ON ? 0.35 : 0))), ovAO: Math.max(0, Math.min(0.8, num('pmovao', 0))),
    // fix1 W9: albedo factor of the painted tufts (?pmovlift, 1 = off; A/B only)
    ovLift: Math.max(0.5, Math.min(1.6, num('pmovlift', 1))),
    // fix2 (verifier r7v_s2_ground_2 W4): ORM roughness floor of the court MOSAIC only (?pmbakermos, 0 = rmin). The camera bands
    // resolve the satin-wet pebble crowns (0.15-0.34) at sub-mm texels: every crown gets a 1-6 px white highlight (g_pebbleCourt
    // > 200 px 1057 near / 351 right, blobs median 2 px on a local median 54-97; RT 0); the 10 mm fixed tile averaged them away
    rmos: Math.min(0.9, Math.max(0, num('pmbakermos', S3 ? 0.5 : ON ? 0.35 : 0))),   // S3: .5   // fix2 default .35 (fx8: .5 = dots 0 but mortar p10 43 > RT 31; 0 = old)
    viewFp: P.get('pmviewfp') !== '0',
    // fix2 W4: tangent-space normal tilt of the court MOSAIC in the tile normal (?pmbakenmos=k, xy x k; 1 = old / ?pmground=0). fx3: the white
    // 1-6 px dots on the dark pebble crowns do not move with the ORM floor (?pmbakermos .4 / .55 = def): grazing-Fresnel sky on the
    // far flanks of the crisp pebble domes (RT dims them with its spec AO, mix( 1, mAO, .7 ))
    nmos: Math.min(1, Math.max(0, num('pmbakenmos', S3 ? 1 : ON ? 0.35 : 1))),   // S3: 1 (full pebble relief)   // fix2 default .35 (fx5: mosR >200 170 -> 9, mosN 735 -> 249, mosN lap = def)
    // r7_s2_final_touch (verifier r7v_s2_ground_5 W5b): albedo gain of the court MOSAIC in the CAMERA-band captures only (?pmbakemosk=k,
    // 1 = verify-5 state). The sub-mm bands resolve the mosaic's non-linear wet-mortar shading (water x.5 / film in the mortar lows,
    // averaged away by the 10 mm fixed tile), so the crisp court reads darker than the stage-1 court; the key-parity meter then lifts
    // the whole frame (g_pebbleCourt gain 1.69 -> 1.92 @128, final/ab1 ct0) and the landing slab's sky mirror +6. k gives the crisp
    // court its stage-1 mean back (crispness kept); fixed / coarse tiles and every other material are untouched
    mosK: Math.min(1.6, Math.max(0.5, num('pmbakemosk', ON ? MOSK_DEF : 1))),
    // fix2 W4 / W7: RELIEF CAVITY into the terrain albedo (?pmbakecav=k[,p], 0 = off): albedo x mix( 1, dot( Nshading, Ngeom )^p, k ).
    // The terrain's micro relief (moss cushions / fibres, soil grain) lives in the tile NORMAL; under the overcast sky the tracer shades
    // it weakly and the denoiser (albedo-demodulated, normal-guided) evens the rest, while RT shows it through its key light + CAS. A
    // darkening-only cavity term carries it in the albedo, which the denoiser keeps (no sheen: it never brightens)
    cav: Math.min(1.5, Math.max(0, num('pmbakecav', 0))), cavP: Math.min(8, Math.max(1, parseFloat((P.get('pmbakecav') || '').split(',')[1]) || 3)),
    // r7 s3 W3b (r7_s3_water, ?pmwaterdown=k, default with ?pmwater=1: 1; 0 = off): the pond floor's missing DOWN-leg. The tracer
    // absorbs only at back-face hits of a transmissive mesh: the open pond sheet absorbs the floor -> surface leg, never the
    // camera's surface -> floor leg (three-gpu-pathtracer attenuate_hit_function). The terrain texels below the water level get
    // albedo x exp( - sigma x k x 1.25 x depth ) (sigma = the live water's extinction, ctx.water.optics; 1.25 = mean refracted
    // path / depth), so the floor reads through the live jade body instead of showing ~sqrt of it
    wdown: (() => {
      const wOn = bakeWaterOn;
      const k = num('pmwaterdown', wOn ? 1 : 0), O = ctx.water?.optics;
      // + the live body's sky-lit in-scatter (?pmwaterscat=k, OPT-IN, default 0): the floor is LIT by the tracer (shade of
      // banks / decks / trees included), so the in-scatter rides on the floor albedo: S = k albedo_s (1 - T_view), capped at .9;
      // T_view = down x up legs. (w2 11-03: the old S / (T_light T_up) hit the cap over the whole pond = an opaque bright-green
      // sheet, fore water 77.8 vs RT 50.0, white door p95 79 > 75: the sheet does not absorb the lighting legs as assumed.)
      const sc = num('pmwaterscat', 0);
      return k > 0 && O ? { k, y: O.waterY, s: O.sigma.slice(), sc, a: (O.scatterAlbedo || [0, 0, 0]).slice() } : null;
    })(),
    // r7 s3 W11 (r7_s3_water, ?pmshore=k, default with ?pmwater=1: 1; 0 = off): the live shore band (water/shoreband.js: a
    // screen-space MULTIPLY decal the capture never sees) on the BAKED bank terrain: 5-16 cm above the water, noise-broken top,
    // weaker on flat ground, biofilm foot on steep faces (same formula, zone = 1: every terrain texel in that height band lies
    // within 1.5 m of the pond outline). Rocks / piers / revetment are not baked: they need the M1 capture hook (NOTES)
    shore: (() => {
      const wOn = bakeWaterOn;
      const k = num('pmshore', wOn ? 1 : 0), O = ctx.water?.optics;
      return k > 0 && O ? { k: Math.min(1.5, k), y: O.waterY } : null;
    })(),
    // cleanup G1 (verifier r7v_s2_ground_3 W4 soil tone): ?pmbakesoil=a[,r] = wet bare soil / bank mud / gravel albedo x a and roughness
    // floor r in the terrain bake (terrain ground.js #ifdef PM_BAKE_SOIL; never moss, puddles, pond floor). 0 / 1 = off
    // r7 s3 parity (11-06): ?pmbakeagg=<C>[,<K>] terrain roughness aggregate (cavity spec occlusion x C, footprint Toksvig K);
    // DEFAULT 1.6,0.35 since 2026-11-09 11:55Z (planner 11-09 bank set = pure fix with matint ?mtsilt v2: pondClient pebbles 96/115 -> 90/106, RT 89/105); ?pmbakeagg=0 = off
    agg: (() => { const q = (P.get('pmbakeagg') ?? '1.6,0.35').split(','); const c = parseFloat(q[0]); if (!(c > 0)) return null; const k = parseFloat(q[1]); return { c: Math.min(4, c), k: Number.isFinite(k) ? Math.max(0, Math.min(1, k)) : 0.35 }; })(),
    soil: (() => {
      const q = (P.get('pmbakesoil') ?? (ON ? SOIL_DEF : '0')).split(',');
      const a = parseFloat(q[0]), r = parseFloat(q[1]);
      if (!(a > 0 && a < 1)) return null;
      // d0, d1 (m): fade the trim out with the distance to the shot camera(s) (default 15 -> 30 m; 0 = everywhere)
      const d0 = parseFloat(q[2]), d1 = parseFloat(q[3]);
      const D0 = Number.isFinite(d0) ? Math.max(0, d0) : 15, D1 = Number.isFinite(d1) ? Math.max(D0 + 0.5, d1) : Math.max(D0 + 0.5, 30);
      return { a: Math.max(0.3, a), r: Number.isFinite(r) ? Math.min(0.95, Math.max(0, r)) : 0, d0: D0, d1: q[2] === '0' ? 0 : D1 };
    })(),
  };
  const f1 = (x) => (Math.round(x * 1e4) / 1e4).toFixed(4);
  // fix2 W7: VIEW tiles (rendered from the picture camera itself) keep the LIVE fwidth relief gate (no PM_BAKE_FP): their texels
  // are ~1/1.6 px, so fwidth is RT's own footprint and the steep-bank cushions / fibres RT shows are kept (the picture-footprint gate
  // below cuts them on steep ground because the top-down tiles stretch them into streaks). ?pmviewfp=0 = the a4 gate in view tiles too
  const bakeDefines = (view) => {
    const d = { PM_BAKE: 1 };
    if (BO.pud) { d.PM_BAKE_PUD = 1; d.PM_BAKE_PUD_A = f1(BO.pudA); d.PM_BAKE_PUD_R = f1(BO.pudR); d.PM_BAKE_PUD_N = f1(BO.pudN); d.PM_BAKE_RIP = f1(BO.pudFloor ? 0 : BO.rip); if (BO.pudFloor) d.PM_BAKE_PUD_FLOOR = 1; }   // planes on: matint's wet-substrate floor, no frozen ripple on it (the rings are on the plane)
    if (BO.soil) {
      d.PM_BAKE_SOIL = 1; d.PM_BAKE_SOIL_A = f1(BO.soil.a); d.PM_BAKE_SOIL_R = f1(BO.soil.r);
      if (BO.soil.d1 > 0) { const g = fpGate(); if (g) { for (const k of Object.keys(g)) if (k.startsWith('PM_BAKE_C')) d['PM_BAKE_S' + k.slice(8)] = g[k]; d.PM_BAKE_SOIL_D0 = f1(BO.soil.d0); d.PM_BAKE_SOIL_D1 = f1(BO.soil.d1); } }
    }
    if (BO.fp && !(view && BO.viewFp)) {
      d.PM_BAKE_FP = 1;
      // ?pmbakefpg=0: cushions forced on everywhere (a1-a3 state: vertical streaks on the hill banks, cushions where RT shows none)
      if (BO.fpg) { const g = fpGate(); if (g) Object.assign(d, g); }
    }
    return d;
  };
  // the picture's pixel footprint for the cushion gate: up to 3 evenly spaced shot cameras (films) or the photo camera;
  // pxa = radians per pixel x fpK (the live fwidth( xz.x ) sums both screen axes and grows on oblique ground)
  let fpMemo;
  function fpGate() {
    if (fpMemo !== undefined) return fpMemo;
    fpMemo = null;
    try {
      const all = sessionCams();
      if (!all.length) return fpMemo;
      let S = null; try { S = ctx.fx?.get?.('photomode')?.session || null; } catch { S = null; }
      const frameH = S && !(S.dietCams && S.dietCams.length) && S.size?.y > 0 ? S.size.y : 1440;
      const n = Math.min(3, all.length), pick = [];
      for (let k = 0; k < n; k++) pick.push(all[Math.round((k * (all.length - 1)) / Math.max(1, n - 1))]);
      const g = {}; let pxa = 0;
      [...new Set(pick)].forEach((c, i) => {
        c.updateMatrixWorld(true);
        const p = new THREE.Vector3().setFromMatrixPosition(c.matrixWorld);
        g['PM_BAKE_C' + i] = `vec3( ${f1(p.x)}, ${f1(p.y)}, ${f1(p.z)} )`;
        pxa = Math.max(pxa, (2 * Math.tan(THREE.MathUtils.degToRad(c.fov) / 2)) / (c.zoom || 1) / frameH);
      });
      g.PM_BAKE_PXA = (pxa * BO.fpK).toExponential(5);
      fpMemo = g;
      bakeStats.fpGate = { cams: Object.keys(g).length - 1, pxa: +(pxa * BO.fpK).toExponential(3) };
    } catch (e) { fpMemo = null; }
    return fpMemo;
  }
  const optSig = JSON.stringify(BO);

  // ---------------------------------------------------------------- capture materials
  const CAPTURE = [
    'gl_FragColor = vec4( max( diffuseColor.rgb, vec3( 0.0 ) ), 1.0 );',
    `gl_FragColor = vec4( 1.0, clamp( roughnessFactor, ${f1(BO.rmin)}, 1.0 ), clamp( metalnessFactor, 0.0, 1.0 ), 1.0 );`,
    `{
      vec3 pmNg = normalize( ( vec4( vNormal, 0.0 ) * viewMatrix ).xyz );
      vec3 pmN = normalize( ( vec4( normal, 0.0 ) * viewMatrix ).xyz );
      if ( dot( pmN, pmNg ) < 0.0 ) pmN = - pmN;
      vec3 pmR = ( vec4( 1.0, 0.0, 0.0, 0.0 ) * viewMatrix ).xyz;
      vec3 pmU = ( vec4( 0.0, 1.0, 0.0, 0.0 ) * viewMatrix ).xyz;
      vec3 pmT = normalize( pmR - vec3( 0.0, 1.0, 0.0 ) * dot( pmNg, pmR ) / max( pmNg.y, 0.08 ) );
      pmT = normalize( pmT - pmNg * dot( pmNg, pmT ) );
      vec3 pmB = normalize( cross( pmNg, pmT ) ); if ( dot( pmB, pmU ) < 0.0 ) pmB = - pmB;
      vec3 pmTS = vec3( dot( pmN, pmT ), dot( pmN, pmB ), dot( pmN, pmNg ) );
      gl_FragColor = vec4( pmTS * 0.5 + 0.5, 1.0 );
    }`,
    // r7 s2 W7: normal of a VIEW tile (steep banks, uv = the picture camera's own screen): the tangent the tracer derives from
    // these UVs is the screen-right direction projected onto the surface ALONG THE VIEW RAY (not vertically as above)
    `{
      vec3 pmNg = normalize( ( vec4( vNormal, 0.0 ) * viewMatrix ).xyz );
      vec3 pmN = normalize( ( vec4( normal, 0.0 ) * viewMatrix ).xyz );
      if ( dot( pmN, pmNg ) < 0.0 ) pmN = - pmN;
      vec3 pmR = ( vec4( 1.0, 0.0, 0.0, 0.0 ) * viewMatrix ).xyz;
      vec3 pmU = ( vec4( 0.0, 1.0, 0.0, 0.0 ) * viewMatrix ).xyz;
      vec3 pmV = normalize( ( vec4( - vViewPosition, 0.0 ) * viewMatrix ).xyz );
      float pmNV = dot( pmNg, pmV ); pmNV = ( pmNV < 0.0 ? - 1.0 : 1.0 ) * max( abs( pmNV ), 0.08 );
      vec3 pmT = normalize( pmR - pmV * dot( pmNg, pmR ) / pmNV );
      pmT = normalize( pmT - pmNg * dot( pmNg, pmT ) );
      vec3 pmB = normalize( cross( pmNg, pmT ) ); if ( dot( pmB, pmU ) < 0.0 ) pmB = - pmB;
      vec3 pmTS = vec3( dot( pmN, pmT ), dot( pmN, pmB ), dot( pmN, pmNg ) );
      gl_FragColor = vec4( pmTS * 0.5 + 0.5, 1.0 );
    }`,
    // r7 s2 W9: overlay tufts - ORM with the leaf roughness floor (4), fuzz normal in the top-down tile frame (5), albedo AO (6)
    `gl_FragColor = vec4( 1.0, clamp( roughnessFactor, ${f1(Math.max(BO.rmin, BO.ovRough))}, 1.0 ), clamp( metalnessFactor, 0.0, 1.0 ), 1.0 );`,
    `{
      vec3 pmN = normalize( ( vec4( normal, 0.0 ) * viewMatrix ).xyz );
      if ( pmN.y < 0.0 ) pmN = - pmN;
      vec3 pmR = ( vec4( 1.0, 0.0, 0.0, 0.0 ) * viewMatrix ).xyz;
      vec3 pmU = ( vec4( 0.0, 1.0, 0.0, 0.0 ) * viewMatrix ).xyz;
      vec3 pmF = normalize( mix( vec3( 0.0, 1.0, 0.0 ), pmN, ${f1(BO.ovFuzz)} ) );
      gl_FragColor = vec4( vec3( dot( pmF, pmR ), dot( pmF, pmU ), pmF.y ) * 0.5 + 0.5, 1.0 );
    }`,
    `gl_FragColor = vec4( max( diffuseColor.rgb, vec3( 0.0 ) ) * ${f1((1 - BO.ovAO) * BO.ovLift)}, 1.0 );`,
  ];
  const capCache = new Map();
  // fix2: mosaic also detected on the JS side (program key '|terrainMosaicN'); the fx3 / fx7 GLSL test held stray backspace bytes
  const mosMemo = new Map();
  function isMosSrc(src) {
    let v = mosMemo.get(src.uuid);
    if (v === undefined) {
      const ck = src.customProgramCacheKey;
      try { v = /terrainMosaic/.test(ck && ck !== THREE.Material.prototype.customProgramCacheKey ? ck.call(src) : ''); } catch { v = false; }
      mosMemo.set(src.uuid, v);
    }
    return v;
  }
  /** a 视频 build (the session carries the shot's camera poses, as fpGate reads them) */
  function isFilm() {
    let S = null; try { S = ctx.fx?.get?.('photomode')?.session || null; } catch { S = null; }
    return !!(S && ((S.dietCams && S.dietCams.length) || S.videoSrc));
  }
  // camK: albedo pass of a camera-band tile for the court mosaic (BO.mosK); renderTile sets it only for the court mosaic
  function captureMaterial(src, mode, view = false, camK = false) {
    camK = camK && mode === 0 && BO.mosK !== 1;
    const key = src.uuid + ':' + mode + (view ? ':v' : '') + (camK ? ':k' : '');
    let m = capCache.get(key);
    if (m) return m;
    const ud = src.userData; src.userData = {};
    try { m = new src.constructor(); m.copy(src); } finally { src.userData = ud; }
    m.userData = ud;
    const obc = src.onBeforeCompile, ck = src.customProgramCacheKey;
    const isMos = isMosSrc(src);
    m.side = THREE.DoubleSide;
    m.defines = Object.assign({}, m.defines || {}, bakeDefines(view));
    if ((mode >= 7 && mode <= 9) || mode === 11) m.defines.MT_BAKE_WT = 1;   // r7 s3 GROUND: matint's bake masks (terrain/ground.js)
    if (mode === 11) m.defines.MT_BAKE_H = 1;   // r7 s3 GROUND V2: matint's relief global mtBakeH (micro m, meso m) for the height capture
    if (BO.mesoNoAO) m.defines.MT_MESO_NOAO = 1;   // r7 s3 GROUND V1 (matint 11-10): no meso occlusion in the bake of a build with displaced ground
    m.onBeforeCompile = function (sh, r) {
      if (obc && obc !== THREE.Material.prototype.onBeforeCompile) obc.call(this, sh, r);
      let tail = CAPTURE[mode];
      // r7 s3 GROUND (parity, ?pmgroundpt): modes 7-9 = matint's MT_BAKE_WT globals (the terrain ground shader only; every other baked
      // surface writes 0 = 'not ground'), mode 10 = the ground height (world y of the terrain surface, 16-bit)
      // mode 8 packs (wL / 1.25, wet, the INPUT tile's texel / 0.064 m, steep): matint's 'under' is not read per hit (mtPtGround); the
      // texel lets groundpt.js evaluate LO at the bake footprint (camera bands: 1-9 mm, varying with depth)
      if (mode >= 7 && mode <= 9) tail = /\bmtBakeI1\b/.test(sh.fragmentShader)
        ? (mode === 8 ? 'gl_FragColor = vec4( mtBakeI2.x, mtBakeI2.y, clamp( max( length( dFdx( vTW ) ), length( dFdy( vTW ) ) ) / 0.064, 0.0, 1.0 ), mtBakeI2.w );' : `gl_FragColor = ${['mtBakeI1', 'mtBakeI2', 'mtBakeT'][mode - 7]};`)
        : 'gl_FragColor = vec4( 0.0 );';
      // mode 11 (GROUND V2, captureHeights, FLOAT target): coarse terrain y, micro relief m, meso relief m, valid (1 = matint's ground
      // shader on top, + its static puddle mask 0..1 (mtBakeH.z): alpha = 1 + pud; anything else baked - paving, mosaic - writes 0). Without matint's mtBakeH the relief is 0 (coarse surface only).
      if (mode === 11) tail = /varying\s+vec3\s+vTW\s*;/.test(sh.fragmentShader) && /\bmtBakeI1\b/.test(sh.fragmentShader)
        ? (/\bmtBakeH\b/.test(sh.fragmentShader) ? 'gl_FragColor = vec4( vTW.y, mtBakeH.x, mtBakeH.y, 1.0 + clamp( mtBakeH.z, 0.0, 1.0 ) );' : 'gl_FragColor = vec4( vTW.y, 0.0, 0.0, 1.0 );')
        : 'gl_FragColor = vec4( 0.0 );';
      if (mode === 10) tail = /varying\s+vec3\s+vTW\s*;/.test(sh.fragmentShader)
        // hi byte in ALPHA (the tracer's sRGB8 arrays store alpha linear = exact), lo byte in r (sRGB round trip <= ~1 level), b = valid;
        // non-ground writes 0 everywhere, so a filtered texel decodes as (256 a + r) / b (deperf 16:06Z: hi in RGB would not survive)
        ? `{ float pmT = floor( clamp( ( vTW.y - ${f1(ymin - 1)} ) / ${f1(ymax - ymin + 2)}, 0.0, 1.0 ) * 65535.0 + 0.5 ); gl_FragColor = vec4( mod( pmT, 256.0 ) / 255.0, 0.0, 1.0, floor( pmT / 256.0 ) / 255.0 ); }`
        : 'gl_FragColor = vec4( 0.0 );';
      // r7 s2 W4: the module's cavity AO (terrain tAO / mosaic mAO, declared in main() before the lighting cut) into the albedo
      if (mode === 0 && (BO.ao > 0 || BO.aoMos > 0)) {
        const fs = sh.fragmentShader;
        const av = /\bfloat\s+tAO\s*;/.test(fs) ? 'tAO' : /\bfloat\s+mRough\s*,\s*mAO\b/.test(fs) ? 'mAO' : null;
        if (av) tail = `gl_FragColor = vec4( max( diffuseColor.rgb, vec3( 0.0 ) ) * pow( clamp( ${av}, 0.02, 1.0 ), ${f1(av === 'mAO' ? BO.aoMos : BO.ao)} ), 1.0 );`;
      }
      // r7 s3 W11: shore band on the baked bank terrain (vTW world position, tNoise = the live noise, pmNg-style geometric normal)
      if (mode === 0 && BO.shore && /varying\s+vec3\s+vTW\s*;/.test(sh.fragmentShader) && /uniform\s+sampler2D\s+tNoise\s*;/.test(sh.fragmentShader))
        tail += `\n{ float pmH = vTW.y - ${f1(BO.shore.y)};
  if ( pmH > - 0.04 && pmH < 0.3 ) {
    float pmN1 = texture2D( tNoise, vTW.xz * 0.55 + vTW.y * 0.25 ).g, pmN2 = texture2D( tNoise, vTW.xz * 2.1 + vec2( vTW.y * 1.9, 0.3 ) ).a;
    float pmTop = ( 0.08 + 0.12 * pmN1 ) * ( 0.8 + 0.4 * pmN2 );
    float pmW = ( 1.0 - smoothstep( pmTop * 0.55, pmTop, pmH ) ) * ( 0.8 + 0.2 * ( 1.0 - smoothstep( 0.0, pmTop * 0.5, pmH ) ) );
    float pmSt = 1.0 - smoothstep( 0.55, 0.85, abs( normalize( ( vec4( vNormal, 0.0 ) * viewMatrix ).xyz ).y ) );
    float pmWet = pmW * mix( 0.45, 1.0, pmSt ) * ${f1(BO.shore.k)};
    float pmFoot = ( 1.0 - smoothstep( 0.0, 0.025 + 0.02 * pmN2, pmH ) ) * pmSt * ${f1(BO.shore.k)};
    gl_FragColor.rgb *= mix( vec3( 1.0 ), vec3( 0.52, 0.55, 0.50 ), clamp( pmWet, 0.0, 1.0 ) ) * mix( vec3( 1.0 ), vec3( 0.80, 0.86, 0.76 ), clamp( pmFoot, 0.0, 1.0 ) );
  } }`;
      // r7 s3 W3b: the pond floor's camera down-leg (terrain only: the shader carries the world position vTW)
      if (mode === 0 && BO.wdown && /varying\s+vec3\s+vTW\s*;/.test(sh.fragmentShader))
        tail += `\n{ float pmD = max( ${f1(BO.wdown.y)} - vTW.y, 0.0 ); vec3 pmSg = vec3( ${BO.wdown.s.map(f1).join(', ')} );
  vec3 pmTd = exp( - pmSg * pmD * ${f1(1.25 * BO.wdown.k)} );
  vec3 pmS = vec3( ${BO.wdown.a.map((v) => v.toExponential(4)).join(', ')} ) * ( 1.0 - pmTd * exp( - pmSg * pmD * 1.25 ) );
  gl_FragColor.rgb = gl_FragColor.rgb * pmTd + min( pmS, vec3( 0.9 ) ) * ${f1(BO.wdown.sc)}; }`;
      if (mode === 0 && BO.cav > 0 && /\bfloat\s+tAO\s*;/.test(sh.fragmentShader))
        tail = `{ float pmCav = pow( clamp( abs( dot( normalize( normal ), normalize( vNormal ) ) ), 0.0, 1.0 ), ${f1(BO.cavP)} );\n` +
          tail.replace('gl_FragColor = vec4( max( diffuseColor.rgb, vec3( 0.0 ) )', `gl_FragColor = vec4( max( diffuseColor.rgb, vec3( 0.0 ) ) * max( 0.0, mix( 1.0, pmCav, ${f1(BO.cav)} ) )`) + '\n}';
      // fix2 W4: the mosaic's ORM with its own roughness floor (mosaic.js declares mRough, mAO)
      if (mode === 1 && BO.rmos > BO.rmin && (isMos || /\bfloat\s+mRough\s*,\s*mAO\b/.test(sh.fragmentShader)))
        tail = `gl_FragColor = vec4( 1.0, clamp( roughnessFactor, ${f1(BO.rmos)}, 1.0 ), clamp( metalnessFactor, 0.0, 1.0 ), 1.0 );`;
      // r7 s3 parity (11-06, pondClient bank shell, DEFAULT OFF): ?pmbakeagg=<C>[,<K>] on the TERRAIN roughness tile (not the mosaic, not
      // puddle film). (a) cavity spec occlusion: the crevices between crumbs / pebbles see no sky (RT: indirectSpecular *= mix( 1, tAO, .6 ));
      // the tracer has no geometry for that relief, so the cavity term pushes their roughness to .9 (C = strength); (b) footprint aggregate
      // (Toksvig): relief below the PICTURE's pixel footprint folds into roughness, r' = sqrt( r^2 + K * s( footprint ) ), 2 mm -> 2 cm.
      // Satin far banks then stop reading as one smooth sky sheet while near wet hollows keep their gloss
      if (mode === 1 && BO.agg && !isMos && /\bfloat\s+tAO\s*;/.test(sh.fragmentShader) && /varying\s+vec3\s+vTW\s*;/.test(sh.fragmentShader))
        tail = `{ float pmR = clamp( roughnessFactor, ${f1(BO.rmin)}, 1.0 ), pmPd = clamp( tPud, 0.0, 1.0 );
  // matint 11-06: MT_REFL's wet micro-hollows (gloss MT_REFL_WR .3, the approved sparse glints) sit in exactly these crevices -> the
  // cavity term spares texels already at hollow gloss (r < .32 untouched, full from .42: satin silt .5 and drier)
  pmR = mix( pmR, max( pmR, 0.9 ), clamp( ( 1.0 - clamp( tAO, 0.0, 1.0 ) ) * ${f1(BO.agg.c)}, 0.0, 1.0 ) * ( 1.0 - pmPd ) * smoothstep( 0.32, 0.42, pmR ) );
#if defined( PM_BAKE_C0 ) && defined( PM_BAKE_PXA )
  float pmAD = distance( vTW, PM_BAKE_C0 );
  #ifdef PM_BAKE_C1
  pmAD = min( pmAD, distance( vTW, PM_BAKE_C1 ) );
  #endif
  #ifdef PM_BAKE_C2
  pmAD = min( pmAD, distance( vTW, PM_BAKE_C2 ) );
  #endif
  // matint 11-06 (?mttoks): the layer textures already fold relief below the BAKE texel into roughness via their mips -> add only the
  // band between the bake texel (fwidth of the top-down bake) and the picture's pixel footprint
  float pmTx = max( fwidth( vTW.x ), fwidth( vTW.z ) );
  pmR = sqrt( pmR * pmR + ${f1(BO.agg.k)} * max( 0.0, smoothstep( 0.002, 0.02, pmAD * PM_BAKE_PXA ) - smoothstep( 0.002, 0.02, pmTx ) ) * ( 1.0 - pmPd ) );
#endif
  gl_FragColor = vec4( 1.0, clamp( pmR, 0.0, 1.0 ), clamp( metalnessFactor, 0.0, 1.0 ), 1.0 ); }`;
      // 11-11 (matint): the puddle floor under a traced plane - the ground texel's specular intensity for the tracer in the ORM tile's
      // alpha (planes-on builds only; the fragment declares pmPudSpec inside PM_BAKE_PUD_FLOOR)
      if (mode === 1 && BO.pud && BO.pudFloor && /\bfloat\s+pmPudSpec\b/.test(sh.fragmentShader)) tail += '\ngl_FragColor.a = clamp( pmPudSpec, 0.0, 1.0 );';
      if (mode === 2 && BO.nmos < 1 && /float\s+mRough\s*,\s*mAO/.test(sh.fragmentShader))
        tail = tail.replace('gl_FragColor = vec4( pmTS * 0.5 + 0.5, 1.0 );', `pmTS = normalize( vec3( pmTS.xy * ${f1(BO.nmos)}, pmTS.z ) ); gl_FragColor = vec4( pmTS * 0.5 + 0.5, 1.0 );`);
      // final touch W5b: the crisp camera-band court mosaic gets its stage-1 mean albedo back (BO.mosK)
      if (camK && isMos) tail += `\ngl_FragColor.rgb = min( gl_FragColor.rgb * ${f1(BO.mosK)}, vec3( 0.95 ) );`;
      sh.fragmentShader = truncateAtLighting(sh.fragmentShader, '\n' + tail + '\n');
    };
    m.customProgramCacheKey = function () { return (ck && ck !== THREE.Material.prototype.customProgramCacheKey ? ck.call(src) : '') + '|pmcap4' + mode + (view ? 'v' : '') + (camK ? 'k' : '') + optSig; };
    capCache.set(key, m);
    return m;
  }

  let capScene = null, courtBox = null;
  const proxies = [], overlays = [], overlayList = [];
  /** instanced wrapper with only the listed instances (shares the source's vertex attributes and index) */
  function overlayMesh(src, idx) {
    const g0 = src.geometry, g = new THREE.InstancedBufferGeometry(), own = [];
    for (const [name, a] of Object.entries(g0.attributes)) {
      if (a.isInstancedBufferAttribute) {
        const w = a.itemSize, arr = new a.array.constructor(idx.length * w);
        for (let k = 0; k < idx.length; k++) arr.set(a.array.subarray(idx[k] * w, idx[k] * w + w), k * w);
        g.setAttribute(name, new THREE.InstancedBufferAttribute(arr, w, a.normalized)); own.push(name);
      } else if (a.isInterleavedBufferAttribute && a.data.isInstancedInterleavedBuffer) return null;
      else g.setAttribute(name, a);
    }
    if (g0.index) g.setIndex(g0.index);
    const m = new THREE.InstancedMesh(g, src.material, idx.length);
    const im = src.instanceMatrix.array;
    for (let k = 0; k < idx.length; k++) m.instanceMatrix.array.set(im.subarray(idx[k] * 16, idx[k] * 16 + 16), k * 16);
    if (src.instanceColor) {
      const c = src.instanceColor.array, arr = new Float32Array(idx.length * 3);
      for (let k = 0; k < idx.length; k++) arr.set(c.subarray(idx[k] * 3, idx[k] * 3 + 3), k * 3);
      m.instanceColor = new THREE.InstancedBufferAttribute(arr, 3);
    }
    m.matrixAutoUpdate = false; m.matrix.copy(src.matrixWorld); m.matrixWorld.copy(src.matrixWorld); m.frustumCulled = false;
    m.userData.src = src.material; m.userData.own = own;
    return m;
  }
  function ensureCapScene() {   // r7 s3 GROUND V2: shared by renderTile and captureHeights (the statements are unchanged)
    if (capScene) return;
    {
      capScene = new THREE.Scene();
      for (const mesh of meshes) {
        const p = new THREE.Mesh(mesh.geometry, mesh.material);
        p.matrixAutoUpdate = false; p.matrix.copy(mesh.matrixWorld); p.frustumCulled = false;
        p.userData.src = mesh.material;
        // final touch W5b: the forecourt mosaic (terrain/court.js 'court_mosaic'; the 花街 path ribbons share the shader, not the gain)
        if (/court_mosaic/.test(mesh.name || '') && isMosSrc(mesh.material)) {
          p.userData.court = true;
          if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
          courtBox = (courtBox || new THREE.Box3().makeEmpty()).union(mesh.geometry.boundingBox.clone().applyMatrix4(mesh.matrixWorld));
        }
        capScene.add(p); proxies.push(p);
      }
      for (const { mesh, idx } of overlayList) {
        if (Array.isArray(mesh.material) || !idx.length) continue;
        try { const o = overlayMesh(mesh, idx); if (o) { capScene.add(o); overlays.push(o); } } catch (e) { console.warn('[photomode] bake overlay', mesh.name, e); }
      }
    }
  }
  function renderTile(renderer, rt, layer, tileIndex, mode) {
    ensureCapScene();
    const t0 = performance.now();
    const t = typeof tileIndex === 'number' ? tiles[tileIndex] : tileIndex;   // GROUND V2: a tile index, or a patch tile object (patchTiles)
    const cm = mode === 2 && t.kind === 'view' ? 3 : mode;   // r7 s2 W7: view tiles take the view-projected tangent frame
    // final touch W5b: court mosaic albedo gain in camera bands, PHOTOS only (the lift it undoes is the photo key meter's; a film keeps
    // its exposure plan, key 0, and the approved 书案 film sees the court through the hall door)
    const camK = mode === 0 && t.kind === 'cam' && BO.mosK !== 1 && !isFilm();
    for (const p of proxies) p.material = captureMaterial(p.userData.src, cm, t.kind === 'view', camK && !!p.userData.court);
    if (camK && courtBox) {   // census: camera-band layers / bands whose frustum holds the court (cap.json scene.textures.bake.assign.mosK*)
      const A = bakeStats.assign, fr = new THREE.Frustum(), pm = new THREE.Matrix4();
      let hit = 0;
      for (const s of t.group || [t]) { pm.multiplyMatrices(s.cam.projectionMatrix, s.cam.matrixWorldInverse); if (fr.setFromProjectionMatrix(pm).intersectsBox(courtBox)) hit++; }
      if (hit) { A.mosKLayers = (A.mosKLayers || 0) + 1; A.mosKBands = (A.mosKBands || 0) + hit; }
    }
    // r7 s2 W9: overlay tufts with their own ORM floor / fuzz normal / AO (options off = the plain capture, hidden in the normal pass)
    const om = mode === 1 && BO.ovRough > 0 ? 4 : mode === 2 && BO.ovFuzz > 0 && t.kind !== 'view' ? 5 : mode === 0 && (BO.ovAO > 0 || BO.ovLift !== 1) ? 6 : cm;
    for (const o of overlays) { o.material = captureMaterial(o.userData.src, om); o.visible = mode < 7 && (mode !== 2 || om === 5) && t.kind !== 'patch'; }   // patch tiles (the PT junction's ground colour / ORM, patchTiles) are GROUND ONLY: no tufts, no litter instances (planner 11-11)
    const prevRT = renderer.getRenderTarget(), prevCol = renderer.getClearColor(new THREE.Color()), prevA = renderer.getClearAlpha();
    const prevTM = renderer.toneMapping, prevAuto = renderer.autoClear, prevShadow = renderer.shadowMap.enabled;
    renderer.toneMapping = THREE.NoToneMapping; renderer.autoClear = false; renderer.shadowMap.enabled = false;
    if (mode === 0) renderer.setClearColor(0x6a6458, 1); else if (mode === 1) renderer.setClearColor(new THREE.Color(1, 0.9, 0), 1); else if (mode >= 7) renderer.setClearColor(0x000000, 0); else renderer.setClearColor(new THREE.Color(0.5, 0.5, 1), 1);
    // r7 s2 camera tiles: the band tiles of one layer set share the layer (horizontal stripes: viewport + scissor per band)
    const group = t.group || [t];
    const size = rt.width || rt.texture?.image?.width || 2048;
    for (const s of group) {
      const st = s.band && (s.band[0] > 0 || s.band[1] < 1);
      if (st) { const y = Math.round(s.band[0] * size), h = Math.round((s.band[1] - s.band[0]) * size); rt.viewport.set(0, y, size, h); rt.scissor.set(0, y, size, h); rt.scissorTest = true; }
      try {
        renderer.setRenderTarget(rt, layer);
        renderer.clear(true, true, false);
        gpuTimed(renderer, 'bake', () => `mode ${mode} ${t.kind} layer ${layer} size ${size}${st ? ' band ' + s.band.map((x) => x.toFixed(3)).join('-') : ''} proxies ${proxies.length}`, () => renderer.render(capScene, s.cam));
      } finally {
        if (st) { rt.viewport.set(0, 0, size, size); rt.scissor.set(0, 0, size, size); rt.scissorTest = false; }
      }
    }
    renderer.setRenderTarget(prevRT); renderer.setClearColor(prevCol, prevA);
    renderer.toneMapping = prevTM; renderer.autoClear = prevAuto; renderer.shadowMap.enabled = prevShadow;
    bakeStats.renders++; bakeStats.ms += performance.now() - t0;
  }

  // ---------------------------------------------------------------- r7 s2 W4(2): CAMERA TILES (graded depth bands per camera)
  // The fixed tiles give ~10 mm texels everywhere: 5.5-11 px per texel on the d07 near ground. Camera tiles are AFFINE tiles in the
  // camera's yaw frame (u = lateral, v = forward) over geometric depth bands of the picture's own ground footprint ([d0, 2 d0],
  // [2 d0, 4 d0] ...), each as wide as the widened frustum at its far edge, 2 bands per 2048^2 layer (horizontal stripes 2048 x 1024,
  // scissored): ~1.3-2.6 px per texel laterally, finer in depth, from the frame bottom to where the fixed 10 mm tiles are as fine.
  // Affine (not a screen homography): the tracer interpolates UVs linearly per triangle, a projective map would warp the near
  // ground by tens of px across the 16-23 cm terrain triangles. The bake camera of a band is the same top-down orthographic camera
  // as a fixed tile, turned to the camera's yaw (screen right = u = the capture's tangent, forward = v), so the normal / tangent
  // frame and the top-down depth order are unchanged. Films: the shot poses (dietCams), evenly spaced, up to ?pmcamn cameras.
  // Budget-neutral: fixed fine tiles no picture needs at full resolution (outside every widened frustum, beyond ?pmtilefar m, or
  // inside a camera band) are baked at 1024^2 into the SMALL array (textures.js userData.pmSmall); the big-array tile layers stay
  // <= ?pmtilelayers (51 = stage 1), so no source map is demoted. ?pmcamtile=0 = stage-1 tiles exactly (?pmtilesmall=0 keeps every
  // fine tile big, i.e. camera tiles only when the 51 layers allow them).
  const CT = {
    on: flag('pmcamtile'), r1: num('pmcamfar', 40), q: Math.max(1.3, num('pmcamq', 1.7)), maxBands: Math.max(1, Math.min(8, Math.round(num('pmcambands', 6)))),
    texMax: num('pmcamtexmax', 0.009), maxCams: Math.max(0, Math.round(num('pmcamn', 3))), layers: Math.round(num('pmtilelayers', 51)),   // = the stage-1 tile layers (r7_s2_pt_surf needs R = 0 new 2048 layers, NOTES 18:2xZ)
    farSmall: num('pmtilefar', 40), small: P.get('pmtilesmall') !== '0', M: 1.08, m: 0.26, ov: 0.3,
    // W7 view tiles: OPT-IN. ?pmviewtile=1 always, =auto: a half frame gets its view tile when >= ?pmviewmin steep triangles facing
    // the camera lie in it. fix1 A/B (shots/r7/s2/ground/fx1, auto): hill banks unchanged (lap 6.29 vs 6.48 noview; the denoiser
    // halves them: dn0 13.5), pondClient banks softer (the view layers push a band piece out) and the pond paper box +10 levels
    view: P.get('pmviewtile') === '1' ? 1 : P.get('pmviewtile') === 'auto' ? 2 : 0, viewMin: Math.max(1, Math.round(num('pmviewmin', 250))),
    uwMargin: num('pmuwmargin', 0.05), viewAfter: Math.round(num('pmviewafter', 1)), steepY: num('pmsteepy', 0.8), viewFacing: num('pmviewface', 0.12),
    y0probe: P.has('pmcamy0') ? P.get('pmcamy0') !== '0' : ON,
    kpx: Math.max(0.3, num('pmcamkpx', 1)), maxSplit: Math.max(1, Math.min(4, Math.round(num('pmcamsplit', 3)))), sp: P.get('pmcamsp') === '2' ? 2 : 1,
  };
  // assign: triangles per tile kind as tileOf hands them to convert.js (fix1: the "tile id per hit" check of the verifier)
  const bakeStats = { renders: 0, ms: 0, opts: BO, cam: { on: CT.on, cams: 0, tiles: 0, layers: 0 }, fine: 0, fineSmall: 0, coarse: 0, assign: { view: 0, cam: 0, fixed: 0, small: 0, coarse: 0 } };
  function sessionCams() {
    let S = null;
    try { S = ctx.fx?.get?.('photomode')?.session || null; } catch { S = null; }
    if (!S) return [];
    const list = S.dietCams && S.dietCams.length ? S.dietCams : (S.cam ? [S.cam] : []);
    return list.filter((c) => c && c.isPerspectiveCamera);
  }
  const gh = (x, z) => { try { const v = ctx.layout?.groundHeight?.(x, z); return Number.isFinite(v) ? v : null; } catch { return null; } };
  /** homography rows (on x, z, 1) of camera c for the plane y = y0: [clipX, clipY, clipW] */
  function homOf(c, y0) {
    c.updateMatrixWorld(true);
    const e = new THREE.Matrix4().multiplyMatrices(c.projectionMatrix, c.matrixWorldInverse).elements;
    const row = (r) => [e[r], e[8 + r], e[4 + r] * y0 + e[12 + r]];
    return [row(0), row(1), row(3)];
  }
  const ap = (h, x, z) => h[0] * x + h[1] * z + h[2];
  /** NDC (sx, sy) -> plane (x, z) via the inverse homography; null at / beyond the horizon */
  function unproject(H, sx, sy) {
    const a = H[0][0] - sx * H[2][0], b = H[0][1] - sx * H[2][1], c = H[0][2] - sx * H[2][2];
    const d = H[1][0] - sy * H[2][0], e = H[1][1] - sy * H[2][1], f = H[1][2] - sy * H[2][2];
    const det = a * e - b * d;
    if (Math.abs(det) < 1e-12) return null;
    const x = (b * f - c * e) / det, z = (c * d - a * f) / det;
    const w = ap(H[2], x, z);
    return w > 0 ? { x, z, w } : null;
  }
  /** median terrain height hit by rays through a 9 x 6 grid of the lower 3/4 of the frame (null: < 6 dry hits) */
  function seenY(c, cp) {
    c.updateMatrixWorld(true);
    const hs = [], d = new THREE.Vector3();
    for (let iy = 0; iy < 6; iy++) for (let ix = 0; ix < 9; ix++) {
      d.set(-0.92 + (1.84 * ix) / 8, -0.95 + (1.2 * iy) / 5, 0.5).unproject(c).sub(cp).normalize();
      if (d.y > -0.005) continue;
      for (let t = 0.3; t < CT.r1 * 1.6; t *= 1.03) {
        const x = cp.x + d.x * t, y = cp.y + d.y * t, z = cp.z + d.z * t;
        const g = gh(x, z); if (g === null) break;
        if (y <= g) { if (g > WY) hs.push(g); break; }
        if (y <= WY - CT.uwMargin) break;   // water surface first
      }
    }
    bakeStats.cam.seen = hs.length;
    if (hs.length < 6) return null;
    hs.sort((a, b) => a - b);
    return hs[Math.floor(hs.length / 2)];
  }
  /** camera band PIECES of camera c, nearest first (null when the picture shows no ground below its horizon). A band [d0, d1]
   *  is split laterally into nl pieces so that its texel is ~CT.kpx px at its near edge (lateral pixel footprint there). */
  function camGroup(c, ci, frameH) {
    const cp = c.getWorldPosition(new THREE.Vector3());
    // fix1: the band plane = the median height of the ground the picture SEES (rays through the lower frame marched against the
    // terrain; water hits ignored), not the ground under the camera: hill (camera above the pond, floor -1.55 m) looks at a hill
    // 2-4 m higher, so its bands sat 1.5-3 m too low and too far (texels ~1.6 px). ?pmcamy0=0 = old
    const y0 = (CT.y0probe ? seenY(c, cp) : null) ?? gh(cp.x, cp.z) ?? Math.max(ymin, Math.min(ymax, cp.y - 1.5));
    const hc = cp.y - y0;
    if (hc < 0.2) return null;
    const H = homOf(c, y0);
    const fw = c.getWorldDirection(new THREE.Vector3()); fw.y = 0;
    if (fw.lengthSq() < 1e-4) return null;
    fw.normalize();
    const rt3 = new THREE.Vector3(-fw.z, 0, fw.x);   // screen right of a camera looking along fw (fw x up)
    const toLD = (p) => { const dx = p.x - cp.x, dz = p.z - cp.z; return [dx * rt3.x + dz * rt3.z, dx * fw.x + dz * fw.z]; };
    // the picture's ground footprint on the plane: the widened NDC border unprojected; lateral extent vs depth along the side edges
    const M = CT.M, N = 64;
    let dmin = Infinity, dmax = 0;
    const sides = [[], []];
    for (let k = 0; k <= N; k++) {
      const t = -M + (2 * M * k) / N;
      for (const [sx, sy, sd] of [[t, -M, -1], [t, M, -1], [-M, t, 0], [M, t, 1]]) {
        const p = unproject(H, sx, sy); if (!p) continue;
        const [l, d] = toLD(p);
        if (d <= 0.05) continue;
        dmin = Math.min(dmin, d); dmax = Math.max(dmax, Math.min(d, CT.r1));
        if (sd >= 0) sides[sd].push([d, l]);
      }
    }
    if (!(dmin < CT.r1) || dmax <= dmin) return null;
    for (const S of sides) S.sort((a, b) => a[0] - b[0]);
    // signed lateral of a side edge at depth d (linear between the nearest samples)
    const latAt = (S, d) => {
      if (!S.length) return null;
      if (S[0][0] >= d) return S[0][1];
      for (let i = 1; i < S.length; i++) if (S[i][0] >= d) { const [d0, l0] = S[i - 1], [d1, l1] = S[i]; return d1 > d0 ? l0 + ((l1 - l0) * (d - d0)) / (d1 - d0) : l1; }
      return S[S.length - 1][1];
    };
    const ext = (d) => { const a = latAt(sides[0], d), b = latAt(sides[1], d); const lo = Math.min(a ?? 0, b ?? 0, 0), hi = Math.max(a ?? 0, b ?? 0, 0); return [lo, hi]; };
    const aPx = (2 * Math.tan(THREE.MathUtils.degToRad(c.fov) / 2)) / (c.zoom || 1) / frameH;   // radians per pixel
    const pieces = [];
    let d0 = Math.max(0.15, dmin * 0.92 - 0.1), bi = 0;
    while (d0 < dmax && bi < CT.maxBands) {
      const d1 = Math.max(d0 * CT.q, d0 + 0.5);
      const dd = Math.min(d1, dmax) + CT.m;
      let [l0, l1] = ext(dd);
      l0 = l0 * 1.04 - 0.3; l1 = l1 * 1.04 + 0.3;
      const W = l1 - l0;
      const pxNear = Math.hypot(d0, hc) * aPx;                           // lateral pixel footprint at the band's near edge
      const nl = Math.max(1, Math.min(CT.maxSplit, Math.ceil(W / 2048 / (CT.kpx * pxNear) - 0.15)));
      if (W / (2048 * nl) > CT.texMax) break;                            // the fixed tiles are as fine from here on
      const lo = d0 - CT.m, hi = d1 + CT.m, hd = (hi - lo) / 2, dc = (lo + hi) / 2;
      const pw = (W + (nl - 1) * 2 * CT.ov) / nl;                         // piece width incl. the overlap with its neighbours
      for (let k = 0; k < nl; k++) {
        const a = l0 + k * (pw - 2 * CT.ov), b = a + pw, lc = (a + b) / 2;
        const cx = cp.x + fw.x * dc + rt3.x * lc, cz = cp.z + fw.z * dc + rt3.z * lc;
        const cam = new THREE.OrthographicCamera(-pw / 2, pw / 2, hd, -hd, 0.1, ymax - ymin + 20);
        cam.position.set(cx, ymax + 10, cz); cam.up.copy(fw); cam.lookAt(cx, ymin, cz);
        cam.updateMatrixWorld(true); cam.updateProjectionMatrix();
        const pv = new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
        const Pj = (x, z) => { const v = new THREE.Vector3(x, 0, z).applyMatrix4(pv); return [v.x * 0.5 + 0.5, v.y * 0.5 + 0.5]; };
        const o = Pj(0, 0), ex = Pj(1, 0), ez = Pj(0, 1);
        const aff0 = [ex[0] - o[0], ez[0] - o[0], o[0], ex[1] - o[1], ez[1] - o[1], o[1]];
        pieces.push({ kind: 'cam', ci, bi, k, nl, cam, aff0, d: [+d0.toFixed(2), +d1.toFixed(2)], depth: hi - lo, width: pw, pxNear: +(pxNear * 1000).toFixed(2), eps: 2.5 / 2048 });
      }
      d0 = d1; bi++;
    }
    if (!pieces.length) return null;
    return { cam: c, y0, hc, dmin, dmax, pieces };
  }
  /** layer uv of (x, z) in camera piece s when inside it (eps from its stripe border), else null */
  function camUV(s, x, z, eps) {
    const a = s.aff, u = a[0] * x + a[1] * z + a[2], v = a[3] * x + a[4] * z + a[5];
    if (u < eps || u > 1 - eps || v < s.band[0] + eps || v > s.band[1] - eps) return null;
    return [u, v];
  }
  // r7 s2 W7: VIEW tiles for steep banks. One top-down projection smears banks into vertical streaks (the fall line gets a few
  // texels; RT samples them triplanar). Steep triangles facing a picture camera take that camera's own screen as their UV (two
  // half-frame layers, ~1.3-1.5 texels / px), baked through the camera itself: the bake sees each bank exactly as the picture
  // does. The perspective map is interpolated linearly per triangle by the tracer, which is exact enough here: a bank facing
  // the camera spans a tiny depth ratio per 16-23 cm triangle (the near flat ground, where it is not, stays on the bands).
  function viewPieces(c, ci, halves) {
    c.updateMatrixWorld(true);
    const out = [];
    const X = 1.06, ov = 0.08;
    for (const [a0, a1] of [[-X, ov], [-ov, X]]) {
      if (halves && !halves[a1 < 0.5 ? 0 : 1]) continue;   // fix1: only the half frames that show steep banks
      const cam = new THREE.PerspectiveCamera(c.fov, c.aspect, Math.max(0.05, c.near || 0.05), 4000);
      cam.zoom = c.zoom || 1; cam.updateProjectionMatrix();
      const sx = 2 / (a1 - a0), cx = (a0 + a1) / 2, sy = 1 / X;
      // NDC sub-window [a0, a1] x [-X, X] -> [-1, 1]^2: row0' = sx (row0 - cx row3), row1' = sy row1 (column-major elements)
      const Pm = cam.projectionMatrix.clone(), e = Pm.elements;
      for (let k = 0; k < 4; k++) { const r0 = e[k * 4], r1 = e[k * 4 + 1], r3 = e[k * 4 + 3]; e[k * 4] = sx * (r0 - cx * r3); e[k * 4 + 1] = sy * r1; }
      cam.projectionMatrix.copy(Pm); cam.projectionMatrixInverse.copy(Pm).invert();
      cam.updateProjectionMatrix = () => {};
      cam.matrixAutoUpdate = false; cam.matrix.copy(c.matrixWorld); cam.matrixWorld.copy(c.matrixWorld); cam.matrixWorldInverse.copy(c.matrixWorld).invert();
      const pv = new THREE.Matrix4().multiplyMatrices(Pm, cam.matrixWorldInverse).elements;
      const pos = c.getWorldPosition(new THREE.Vector3());
      out.push({ kind: 'view', ci, bi: -1, cam, pv, pos: [pos.x, pos.y, pos.z], near: cam.near, half: a1 < 0.5 ? 'L' : 'R', d: [0, 0], depth: 0, width: 0, eps: 2.5 / 2048 });
    }
    return out;
  }
  /** layer uv of the point (x, y, z) in view piece s when inside it, else null */
  function viewUV(s, x, y, z, eps) {
    const e = s.pv;
    const w = e[3] * x + e[7] * y + e[11] * z + e[15];
    if (!(w > s.near * 2)) return null;
    const u = ((e[0] * x + e[4] * y + e[8] * z + e[12]) / w) * 0.5 + 0.5, v = ((e[1] * x + e[5] * y + e[9] * z + e[13]) / w) * 0.5 + 0.5;
    if (eps !== undefined && (u < eps || u > 1 - eps || v < eps || v > 1 - eps)) return null;
    return [u, v];
  }
  // world height of a bake-mesh vertex by its (x, z): convert.js passes only x, z (NOTES request to r7_s2_pt_surf for y)
  let yMap = null;
  const yKey = (ix, iz) => (ix + 65536) * 262144 + (iz + 65536);
  function buildYMap() {
    yMap = new Map();
    const v = new THREE.Vector3();
    for (const m of meshes) {
      const pa = m.geometry.attributes.position; if (!pa) continue;
      for (let i = 0; i < pa.count; i++) { v.fromBufferAttribute(pa, i).applyMatrix4(m.matrixWorld); yMap.set(yKey(Math.round(v.x * 64), Math.round(v.z * 64)), [v.x, v.y, v.z]); }
    }
  }
  function yAt(x, z) {
    if (!yMap) return null;
    const ix = Math.round(x * 64), iz = Math.round(z * 64);
    let best = null, bd = 1e-6;
    for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) {
      const e = yMap.get(yKey(ix + di, iz + dj)); if (!e) continue;
      const d = (e[0] - x) ** 2 + (e[2] - z) ** 2; if (d < bd) { bd = d; best = e[1]; }
    }
    return best;
  }
  // r7 s2: the pond floor (terrain below the water line + a margin) stays on the fixed tiles: it is seen through the refracting
  // water, where a view tile would show what the straight view sees there (the near bank) and the bands add nothing (a1 pondClient)
  const WY = (Number.isFinite(ctx.layout?.WATER_Y) ? ctx.layout.WATER_Y : -1e9) + CT.uwMargin;
  const viewTiles = [];   // tile indices of view pieces
  const camTiles = [];   // tile indices of camera pieces, nearest bands first
  const dispClones = new Map();   // GROUND V2 (dispTile): base tile index x 8 + cls -> clone tile index
  function planCamTiles() {
    const all = sessionCams();
    bakeStats.cam.sessionCams = all.length;
    if (!all.length) return;
    let S = null; try { S = ctx.fx?.get?.('photomode')?.session || null; } catch { S = null; }
    const frameH = S && !(S.dietCams && S.dietCams.length) && S.size?.y > 0 ? S.size.y : 1440;
    // fine tiles some picture needs at full resolution: a terrain vertex inside a (widened) frustum, nearer than farSmall and not
    // inside a camera piece. Pieces (one stripe each, CT.sp stripes per layer set of 3 layers) go to evenly spaced shot poses,
    // nearest bands first, while the big-array tile layers stay <= CT.layers.
    const fr = all.map((c) => {
      const k = c.clone(); k.fov = Math.min(170, c.fov * 1.15); k.updateProjectionMatrix(); k.updateMatrixWorld(true);
      return { f: new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(k.projectionMatrix, k.matrixWorldInverse)), p: k.getWorldPosition(new THREE.Vector3()) };
    });
    // fix1: TRIANGLES of the bake meshes (sampled to <= ~400 k), not vertices: a fixed tile is needed when an in-picture triangle
    // is not inside one camera piece (the tileOf rule). The vertex test let a tile go to the 1024 small array while the court
    // mosaic's long earcut triangles (each vertex inside SOME band) still fell back to it: blurred lens patches at g_pebbleCourt.
    const v3 = new THREE.Vector3();
    let triTotal = 0;
    for (const m of meshes) { const g = m.geometry; triTotal += g.index ? g.index.count / 3 : (g.attributes.position?.count || 0) / 3; }
    const tstep = Math.max(1, Math.floor(triTotal / 400000));
    const T = [];
    for (const m of meshes) {
      const g = m.geometry, pa = g.attributes.position; if (!pa) continue;
      const ix = g.index ? g.index.array : null, n3 = ix ? ix.length : pa.count;
      const e = m.matrixWorld.elements;
      const W = (i) => { const x = pa.getX(i), y = pa.getY(i), z = pa.getZ(i); T.push(e[0] * x + e[4] * y + e[8] * z + e[12], e[1] * x + e[5] * y + e[9] * z + e[13], e[2] * x + e[6] * y + e[10] * z + e[14]); };
      for (let f = 0; f + 2 < n3; f += 3 * tstep) { if (ix) { W(ix[f]); W(ix[f + 1]); W(ix[f + 2]); } else { W(f); W(f + 1); W(f + 2); } }
    }
    const nT = T.length / 9;
    const nFine = nx * nz, nCoarse = coarseIndex >= 0 ? 1 : 0;
    const pick = (n) => { if (n <= 0) return []; if (all.length <= n) return all.slice(); const o = []; for (let k = 0; k < n; k++) o.push(all[Math.round((k * (all.length - 1)) / Math.max(1, n - 1))]); return [...new Set(o)]; };
    const picked = pick(Math.min(CT.maxCams, all.length));
    const groups = picked.map((c, ci) => camGroup(c, ci, frameH)).filter(Boolean);
    // per triangle: in-picture (a vertex in a widened frustum nearer than farSmall), the fixed tile of its centroid (tileOf),
    // above the water line; W7: steep triangles facing a picked camera inside its frame, per half frame (view tile census)
    const inPic = new Uint8Array(nT), cTile = new Int32Array(nT).fill(-1), above = new Uint8Array(nT);
    const steepHalf = picked.map(() => [0, 0]);
    const pvs = picked.map((c) => { c.updateMatrixWorld(true); return { e: new THREE.Matrix4().multiplyMatrices(c.projectionMatrix, c.matrixWorldInverse).elements, p: c.getWorldPosition(new THREE.Vector3()) }; });
    for (let t = 0; t < nT; t++) {
      const o = t * 9;
      const ax = T[o], ay = T[o + 1], az = T[o + 2], bx = T[o + 3], by = T[o + 4], bz = T[o + 5], cx = T[o + 6], cy = T[o + 7], cz = T[o + 8];
      above[t] = Math.min(ay, by, cy) >= WY ? 1 : 0;
      for (let k = 0; k < 9 && !inPic[t]; k += 3) {
        v3.set(T[o + k], T[o + k + 1], T[o + k + 2]);
        for (const F of fr) if (F.p.distanceTo(v3) < CT.farSmall && F.f.containsPoint(v3)) { inPic[t] = 1; break; }
      }
      const mx = (ax + bx + cx) / 3, mz = (az + bz + cz) / 3;
      const i = Math.floor((mx - fine.x0) / fine.sx), j = Math.floor((mz - fine.z0) / fine.sz);
      if (i >= 0 && i < nx && j >= 0 && j < nz) {
        const ft = tiles[j * nx + i];
        if (Math.min(ax, bx, cx) >= ft.ax0 && Math.max(ax, bx, cx) <= ft.ax0 + ft.w && Math.min(az, bz, cz) >= ft.az0 && Math.max(az, bz, cz) <= ft.az0 + ft.h) cTile[t] = j * nx + i;
      }
      if (CT.view && above[t] && inPic[t]) {
        const ux = bx - ax, uy = by - ay, uz = bz - az, wx = cx - ax, wy = cy - ay, wz = cz - az;
        let qx = uy * wz - uz * wy, qy = uz * wx - ux * wz, qz = ux * wy - uy * wx;
        const ql = Math.hypot(qx, qy, qz) || 1; qx /= ql; qy /= ql; qz /= ql;
        if (qy < 0) { qx = -qx; qy = -qy; qz = -qz; }
        if (qy < CT.steepY) {
          const my = (ay + by + cy) / 3;
          for (let ci = 0; ci < pvs.length; ci++) {
            const { e, p } = pvs[ci];
            const fx = p.x - mx, fy = p.y - my, fz = p.z - mz, fl = Math.hypot(fx, fy, fz) || 1;
            if ((qx * fx + qy * fy + qz * fz) / fl < CT.viewFacing) continue;
            const w = e[3] * mx + e[7] * my + e[11] * mz + e[15]; if (!(w > 0.1)) continue;
            const sx = (e[0] * mx + e[4] * my + e[8] * mz + e[12]) / w, sy = (e[1] * mx + e[5] * my + e[9] * mz + e[13]) / w;
            if (Math.abs(sx) > 1.02 || Math.abs(sy) > 1.02) continue;
            if (sx < 0.04) steepHalf[ci][0]++;
            if (sx > -0.04) steepHalf[ci][1]++;
            break;
          }
        }
      }
    }
    // priority: band 0 of every camera, then band 1 ... (all lateral pieces of a band together)
    const order = [];
    const maxB = groups.reduce((a, g) => Math.max(a, ...g.pieces.map((p) => p.bi + 1)), 0);
    const views = CT.view ? picked.flatMap((c, ci) => {
      const h = CT.view === 1 ? null : [steepHalf[ci][0] >= CT.viewMin, steepHalf[ci][1] >= CT.viewMin];
      return h && !h[0] && !h[1] ? [] : viewPieces(c, ci, h);
    }) : [];
    bakeStats.cam.viewSteep = steepHalf;
    for (let b = 0; b < maxB; b++) {
      for (const g of groups) for (const p of g.pieces) if (p.bi === b) order.push(p);
      if (b === CT.viewAfter) order.push(...views.splice(0));
    }
    order.push(...views);
    // stripes: CT.sp per layer (sp 2: 2048 x 1024 each); layer sets of a choice of n pieces = ceil(n / sp)
    const place = (list) => list.map((p, i) => {
      const sp = CT.sp, slot = i % sp, band = sp === 1 ? [0, 1] : [slot / sp, (slot + 1) / sp], bh = band[1] - band[0];
      const a = p.aff0;
      if (p.kind === 'view') return { ...p, set: Math.floor(i / sp), band: [0, 1] };   // view pieces need sp 1 (the whole layer)
      return { ...p, set: Math.floor(i / sp), band, aff: [a[0], a[1], a[2], a[3] * bh, a[4] * bh, a[5] * bh + band[0]], texelMM: [+((p.width / 2048) * 1000).toFixed(2), +((p.depth / (2048 * bh)) * 1000).toFixed(2)] };
    });
    // first camera piece (in priority order) that holds the whole triangle (pieces cover the same ground whatever their stripe,
    // so membership does not depend on how many are placed): covered by a choice of n pieces <=> first < n
    const first = new Int32Array(nT).fill(1 << 30);
    const flat = order.map((p) => (p.kind === 'cam' ? { aff: p.aff0, band: [0, 1], eps: p.eps } : null));
    for (let t = 0; t < nT; t++) {
      if (!inPic[t] || !above[t]) continue;
      const o = t * 9;
      for (let k = 0; k < flat.length; k++) {
        const s = flat[k]; if (!s) continue;
        if (camUV(s, T[o], T[o + 2], s.eps) && camUV(s, T[o + 3], T[o + 5], s.eps) && camUV(s, T[o + 6], T[o + 8], s.eps)) { first[t] = k; break; }
      }
    }
    const needOf = (n) => {
      const need = new Uint8Array(nFine);
      for (let t = 0; t < nT; t++) if (inPic[t] && first[t] >= n && cTile[t] >= 0) need[cTile[t]] = 1;
      return need;
    };
    let n = Math.min(order.length, 63 - tiles.length), placed = [], need = null;   // convert.js prepareBaked keys vertices by tile < 64
    for (;;) {
      // keep whole bands where possible: trim to a band boundary when cutting
      placed = place(order.slice(0, n));
      need = needOf(n);
      let F = 0; for (let k = 0; k < nFine; k++) F += need[k];
      if (!CT.small) F = nFine;
      const sets = Math.ceil(n / CT.sp);
      if (3 * (F + nCoarse + sets) <= CT.layers || n === 0) break;
      n--;
    }
    // apply: unneeded fine tiles -> small array; layer sets -> textures shared by their stripes
    if (CT.small) for (let k = 0; k < nFine; k++) if (!need[k]) for (const t of [tiles[k].texAlbedo, tiles[k].texOrm, tiles[k].texNormal]) { t.userData.pmSmall = true; delete t.userData.pmBig; }
    const setsN = Math.ceil(placed.length / CT.sp);
    for (let si = 0; si < setsN; si++) {
      const mk = (name) => { const t = new THREE.Texture(); t.name = name; t.userData.pmBig = true; return t; };
      const tex = [mk('pm_camtile_albedo'), mk('pm_camtile_orm'), mk('pm_camtile_normal')];
      const members = placed.filter((p) => p.set === si).map((p) => ({ ...p, texAlbedo: tex[0], texOrm: tex[1], texNormal: tex[2] }));
      for (const m of members) { m.group = members; m.index = tiles.length; tiles.push(m); }
      const first = members[0].index;
      tex.forEach((t, mode) => { t.userData.pmRender = (r, rt, layer) => renderTile(r, rt, layer, first, mode); });
    }
    const mine = tiles.filter((t) => t.kind === 'cam').sort((a, b) => a.d[0] - b.d[0]);
    for (const t of mine) camTiles.push(t.index);
    for (const t of tiles) if (t.kind === 'view') viewTiles.push(t.index);
    if (viewTiles.length || camTiles.length) buildYMap();
    bakeStats.cam.view = viewTiles.length; bakeStats.cam.tris = nT; bakeStats.cam.tstep = tstep;
    bakeStats.cam.cams = groups.length; bakeStats.cam.sets = setsN; bakeStats.cam.tiles = camTiles.length; bakeStats.cam.layers = 3 * setsN; bakeStats.cam.frameH = frameH;
    bakeStats.cam.bands = groups.map((g) => ({ y0: +g.y0.toFixed(2), h: +g.hc.toFixed(2), dmin: +g.dmin.toFixed(2), dmax: +g.dmax.toFixed(2),
      bands: [...new Set(g.pieces.map((p) => p.bi))].map((b) => { const ps = g.pieces.filter((p) => p.bi === b), u = mine.filter((t) => t.ci === ps[0].ci && t.bi === b); return { d: ps[0].d, nl: ps[0].nl, used: u.length, mm: u[0]?.texelMM || null, pxMM: ps[0].pxNear }; }) }));
  }

  return {
    tiles,
    get count() { return meshes.length; },
    /** r5: ground-cover instances dropped by the diet ([{ mesh, idx }]), painted into albedo / ORM */
    overlay(list) { overlayList.length = 0; if (P.get('pmoverlay') !== '0') overlayList.push(...list); },   // ?pmoverlay=0: debug, no tuft painting
    /** r7 s3 GROUND V2 (parity, photomode/grounddisp.js): HEIGHT CAPTURE for a displaced patch. The baked meshes are rendered top-down
     *  with ONE TEXEL PER GRID VERTEX into a float target: (coarse terrain y, micro relief m, meso relief m, valid) = matint's own
     *  shader, so the numbers are RT's by construction and band-limited at the grid spacing by the texture mips. Returns a
     *  Float32Array in grid order (index (j * nu + i) * 4). Called by gtarget.js / the V3 rings only (never on default pages).
     *  opt.groundOnly: only the terrain ground meshes are drawn (material 'terrain_ground') = the ground UNDER baked stones / paving too
     *  (every cell of the terrain valid); the plain capture then tells which cells are covered (valid there = 0). */
    captureHeights(renderer, grid, opt = {}) {
      ensureCapScene();
      const t0 = performance.now(), { nu, nv, du, dv, su, sv } = grid;
      const cam = new THREE.OrthographicCamera(-(su + du) / 2, (su + du) / 2, (sv + dv) / 2, -(sv + dv) / 2, 0.1, ymax - ymin + 20);
      // camera frame X = U, Y = -V, Z = +y (straight down, like the tile cameras' up = -z): image row r <-> grid row nv - 1 - r
      cam.matrixAutoUpdate = false;
      cam.matrix.set(grid.ux, -grid.vx, 0, grid.cx, 0, 0, 1, ymax + 10, grid.uz, -grid.vz, 0, grid.cz, 0, 0, 0, 1);
      cam.updateMatrixWorld(true); cam.updateProjectionMatrix();
      const rt = new THREE.WebGLRenderTarget(nu, nv, { type: THREE.FloatType, format: THREE.RGBAFormat, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: true });
      for (const p of proxies) p.material = captureMaterial(p.userData.src, 11);
      const hid = [];
      if (opt.groundOnly) for (const p of proxies) if (p.visible && p.userData.src?.name !== 'terrain_ground') { p.visible = false; hid.push(p); }
      for (const o of overlays) o.visible = false;
      const prevRT = renderer.getRenderTarget(), prevCol = renderer.getClearColor(new THREE.Color()), prevA = renderer.getClearAlpha();
      const prevTM = renderer.toneMapping, prevAuto = renderer.autoClear, prevShadow = renderer.shadowMap.enabled;
      const px = new Float32Array(nu * nv * 4), out = new Float32Array(nu * nv * 4);
      try {
        renderer.toneMapping = THREE.NoToneMapping; renderer.autoClear = false; renderer.shadowMap.enabled = false;
        renderer.setClearColor(0x000000, 0);
        renderer.setRenderTarget(rt);
        renderer.clear(true, true, false);
        gpuTimed(renderer, 'bake', () => `mode 11 heights ${nu} x ${nv} proxies ${proxies.length}`, () => renderer.render(capScene, cam));
        renderer.readRenderTargetPixels(rt, 0, 0, nu, nv, px);
      } finally {
        for (const p of hid) p.visible = true;
        renderer.setRenderTarget(prevRT); renderer.setClearColor(prevCol, prevA);
        renderer.toneMapping = prevTM; renderer.autoClear = prevAuto; renderer.shadowMap.enabled = prevShadow;
        rt.dispose();
      }
      let nValid = 0;
      for (let r = 0; r < nv; r++) out.set(px.subarray(r * nu * 4, (r + 1) * nu * 4), (nv - 1 - r) * nu * 4);
      for (let k = 3; k < out.length; k += 4) if (out[k] >= 0.5) nValid++;
      bakeStats.heights = { nu, nv, valid: nValid, groundOnly: !!opt.groundOnly, hidden: hid.length, ms: Math.round(performance.now() - t0) };
      return out;
    },
    /** r7 s3 GROUND V2 (parity; convert.js for a displaced patch): the tile entry for DISPLACED ground triangles that would lie on tile
     *  k = a clone sharing k's textures / layers / uv (no new layer) WITHOUT the baked normal map (the displaced mesh carries that
     *  relief) and with disp = { cls, spacing } (materials.js: the ground-hook sentinel 4096 + cls). Made on demand, by a patch only. */
    dispTile(k, cls, spacing) {
      const key = k * 8 + cls;
      let c = dispClones.get(key);
      if (c === undefined) { c = tiles.length; tiles.push({ ...tiles[k], texNormal: null, disp: { cls, spacing }, index: c, base: k }); dispClones.set(key, c); bakeStats.dispTiles = dispClones.size; }
      return c;
    },
    /** r7 s3 GROUND V2 (junction in PT): top-down GROUND COLOUR and ORM over the patch rectangle (the capture of the baked meshes like
     *  every tile; 1024² layers of the small array) for hits on rocks / bark standing in the patch. NOT in `tiles` (no triangle is
     *  assigned to it): the caller hands texAlbedo / texOrm to texArrays.extra. aff = world (x, z) -> uv (rows: v = 1 at grid j = 0). */
    patchTiles(grid) {
      const w = grid.su, h = grid.sv;
      const cam = new THREE.OrthographicCamera(-w / 2, w / 2, h / 2, -h / 2, 0.1, ymax - ymin + 20);
      cam.matrixAutoUpdate = false;
      cam.matrix.set(grid.ux, -grid.vx, 0, grid.cx, 0, 0, 1, ymax + 10, grid.uz, -grid.vz, 0, grid.cz, 0, 0, 0, 1);
      cam.updateMatrixWorld(true); cam.updateProjectionMatrix();
      const pv = new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
      const Pq = (x, z) => { const v = new THREE.Vector3(x, 0, z).applyMatrix4(pv); return [v.x * 0.5 + 0.5, v.y * 0.5 + 0.5]; };
      const o = Pq(0, 0), ex = Pq(1, 0), ez = Pq(0, 1);
      const t = { kind: 'patch', cam, w, h, aff: [ex[0] - o[0], ez[0] - o[0], o[0], ex[1] - o[1], ez[1] - o[1], o[1]] };
      const mk = (name, mode) => { const x = new THREE.Texture(); x.name = name; x.userData.pmSmall = true; x.userData.pmRender = (r, rt, layer) => renderTile(r, rt, layer, t, mode); return x; };
      t.texAlbedo = mk('pm_patch_albedo', 0); t.texOrm = mk('pm_patch_orm', 1);
      bakeStats.patchTiles = (bakeStats.patchTiles || 0) + 1;
      return t;
    },
    get overlayInstances() { return overlayList.reduce((a, x) => a + x.idx.length, 0); },
    accepts(m) { return !m.transparent; },
    /** called with the meshes whose material was classified 'bake' */
    setup(list) {
      meshes.length = 0; meshes.push(...list);
      const box = new THREE.Box3(), b = new THREE.Box3();
      for (const m of meshes) { if (!m.geometry.boundingBox) m.geometry.computeBoundingBox(); b.copy(m.geometry.boundingBox).applyMatrix4(m.matrixWorld); box.union(b); }
      if (box.isEmpty()) return;
      ymin = box.min.y; ymax = box.max.y;
      const fx0 = Math.max(box.min.x, G.minX - 6), fx1 = Math.min(box.max.x, G.maxX + 6);
      const fz0 = Math.max(box.min.z, G.minZ - 6), fz1 = Math.min(box.max.z, G.maxZ + 6);
      nx = Math.max(1, Math.ceil((fx1 - fx0) / 18)); nz = Math.max(1, Math.ceil((fz1 - fz0) / 18));
      const sx = (fx1 - fx0) / nx, sz = (fz1 - fz0) / nz;
      fine = { x0: fx0, z0: fz0, x1: fx1, z1: fz1, sx, sz };
      for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) makeTile(fx0 + i * sx, fz0 + j * sz, sx, sz, MARGIN);
      const covers = box.min.x < fx0 - 0.5 || box.max.x > fx1 + 0.5 || box.min.z < fz0 - 0.5 || box.max.z > fz1 + 0.5;
      if (covers) { coarseIndex = tiles.length; makeTile(box.min.x, box.min.z, box.max.x - box.min.x, box.max.z - box.min.z, 2); }
      if (CT.on) { try { planCamTiles(); } catch (e) { console.warn('[photomode] camera tiles', e); bakeStats.cam.error = String(e); } }
      // r7 s3 GROUND step 2 (parity, ?pmgroundpt): ground INPUT tiles for the camera-band layer sets = the near field where
      // photomode/groundpt.js runs: texGI1 = matint's pre-blend weights (mtBakeI1, mode 7), texGI2 = (litter, wet, input texel, steep)
      // (mode 8). 1024² in the SMALL array (pmSmall): the 51 big tile layers and the source maps are untouched. Shared by the band members
      // like their albedo (same uv); materials.js (deperf) maps them to the stand-in's sheenColorMap / sheenRoughnessMap. pmGroundIn =
      // optional (textures.js drops them first when the small array is full -> index -1 -> the bake as today).
      if (BO.groundpt) {
        const sets = new Map();
        for (const t of tiles) {
          if (t.kind !== 'cam') continue;
          let g = sets.get(t.texAlbedo);
          if (!g) {
            const first = t.group && t.group[0] ? t.group[0].index : t.index;
            g = [7, 8].map((mode) => { const x = new THREE.Texture(); x.name = 'pm_camtile_gi' + (mode - 6); x.userData.pmSmall = true; x.userData.pmGroundIn = true; x.userData.pmRender = (r, rt, layer) => renderTile(r, rt, layer, first, mode); return x; });
            sets.set(t.texAlbedo, g);
          }
          t.texGI1 = g[0]; t.texGI2 = g[1];
        }
        bakeStats.groundIn = { sets: sets.size, layers: 2 * sets.size };
      }
      bakeStats.fine = nx * nz; bakeStats.coarse = coarseIndex >= 0 ? 1 : 0;
      bakeStats.fineSmall = tiles.slice(0, nx * nz).filter((t) => t.texAlbedo.userData.pmSmall).length;
      const info = { opts: BO, cam: bakeStats.cam, fine: bakeStats.fine, fineSmall: bakeStats.fineSmall, coarse: bakeStats.coarse, stats: bakeStats };
      for (const t of tiles) t.texAlbedo.userData.pmBakeInfo = info;   // textures.js stats.bake (r7cap records scene.textures)
    },
    get stats() { return bakeStats; },
    tileOf(ax, az, bx, bz, cx, cz, ay, by, cy) {
      const k = this.tileOf0(ax, az, bx, bz, cx, cz, ay, by, cy), t = tiles[k], A = bakeStats.assign;   // fix1: triangles per tile kind
      if (t) { if (t.kind === 'view') A.view++; else if (t.kind === 'cam') A.cam++; else if (k === coarseIndex) A.coarse++; else if (t.texAlbedo.userData.pmSmall) A.small++; else A.fixed++; }
      return k;
    },
    tileOf0(ax, az, bx, bz, cx, cz, ay, by, cy) {
      if (!fine) return 0;
      // r7 s2: heights (convert.js passes x, z only: looked up); triangles reaching below the water line -> fixed tiles only
      if ((viewTiles.length || camTiles.length) && ay === undefined) { ay = yAt(ax, az); by = yAt(bx, bz); cy = yAt(cx, cz); }
      const uw = ay !== undefined && ay !== null && by !== null && cy !== null && Math.min(ay, by, cy) < WY;
      // r7 s2 W7: steep triangles facing a picture camera -> its view tile (every vertex on its screen, in front of it)
      if (viewTiles.length && uw) bakeStats.assign.uw = (bakeStats.assign.uw || 0) + 1;
      if (viewTiles.length && !uw) {
        if (!(ay !== null && by !== null && cy !== null && ay !== undefined)) bakeStats.assign.noY = (bakeStats.assign.noY || 0) + 1;
        if (ay !== null && by !== null && cy !== null && ay !== undefined) {
          const ux = bx - ax, uy = by - ay, uz = bz - az, vx = cx - ax, vy = cy - ay, vz = cz - az;
          let nx3 = uy * vz - uz * vy, ny3 = uz * vx - ux * vz, nz3 = ux * vy - uy * vx;
          const nl = Math.hypot(nx3, ny3, nz3) || 1; nx3 /= nl; ny3 /= nl; nz3 /= nl;
          if (ny3 < 0) { nx3 = -nx3; ny3 = -ny3; nz3 = -nz3; }
          if (ny3 < CT.steepY) {
            const mx3 = (ax + bx + cx) / 3, my3 = (ay + by + cy) / 3, mz3 = (az + bz + cz) / 3;
            const D = bakeStats.assign; D.steep = (D.steep || 0) + 1;   // fix1 census: steep triangles and why they miss a view tile
            let face = false;
            for (const k of viewTiles) {
              const s = tiles[k];
              const fx = s.pos[0] - mx3, fy = s.pos[1] - my3, fz = s.pos[2] - mz3, fl = Math.hypot(fx, fy, fz) || 1;
              if ((nx3 * fx + ny3 * fy + nz3 * fz) / fl < CT.viewFacing) continue;
              face = true;
              if (viewUV(s, ax, ay, az, s.eps) && viewUV(s, bx, by, bz, s.eps) && viewUV(s, cx, cy, cz, s.eps)) return k;
            }
            if (face) D.steepOff = (D.steepOff || 0) + 1; else D.steepBack = (D.steepBack || 0) + 1;
          }
        }
      }
      // r7 s2: camera tiles first (every vertex inside the sub-tile, in front of the camera)
      if (!uw) for (const k of camTiles) {
        const s = tiles[k];
        if (camUV(s, ax, az, s.eps) && camUV(s, bx, bz, s.eps) && camUV(s, cx, cz, s.eps)) return k;
      }
      const mx = (ax + bx + cx) / 3, mz = (az + bz + cz) / 3;
      const i = Math.floor((mx - fine.x0) / fine.sx), j = Math.floor((mz - fine.z0) / fine.sz);
      if (i >= 0 && i < nx && j >= 0 && j < nz) {
        const t = tiles[j * nx + i];
        const lo = Math.min(ax, bx, cx), hi = Math.max(ax, bx, cx), lz = Math.min(az, bz, cz), hz = Math.max(az, bz, cz);
        if (lo >= t.ax0 && hi <= t.ax0 + t.w && lz >= t.az0 && hz <= t.az0 + t.h) return j * nx + i;
      }
      return coarseIndex >= 0 ? coarseIndex : Math.max(0, Math.min(tiles.length - 1, (Math.min(nz - 1, Math.max(0, j))) * nx + Math.min(nx - 1, Math.max(0, i))));
    },
    uvOf(tile, x, z, y) {
      const t = tiles[tile];
      if (t.kind === 'view') { const yy = y !== undefined ? y : yAt(x, z); return viewUV(t, x, yy ?? 0, z) || [0.5, 0.5]; }
      const a = t.aff;   // fixed tiles and camera bands alike (affine; bands carry their stripe in aff)
      return [a[0] * x + a[1] * z + a[2], a[3] * x + a[4] * z + a[5]];
    },
    dispose() {
      for (const m of capCache.values()) m.dispose(); capCache.clear(); capScene = null; proxies.length = 0;
      // overlay wrappers SHARE the live vertex buffers: detach them before dispose (that would delete the live GL buffers)
      for (const o of overlays) {
        const g = o.geometry;
        for (const name of Object.keys(g.attributes)) if (!o.userData.own.includes(name)) g.deleteAttribute(name);
        g.setIndex(null); g.dispose(); o.dispose();
      }
      overlays.length = 0; overlayList.length = 0;
    },
  };
}

// ---------------------------------------------------------------- r7 s2 fix1: TESSELLATION of oversized bake triangles (build only)
// tileOf puts a triangle on a camera band only when all three vertices lie inside one band piece. The court mosaic (terrain/
// court.js: one earcut polygon of the whole forecourt, metre-long slivers) therefore fell back to the fixed tile: lens-shaped
// blurred patches with polygonal crisp / blur seams at g_pebbleCourt (verifier r7v_s2_ground_1 W4). For the build, terrain bake
// meshes (root 'terrain', custom-shader standard material, no map) near a picture camera whose triangles are longer than
// 1.6 cells are clipped to an xz grid of ?pmtesscell m (0.3; < the 0.52 m band overlap): CONFORMING (neighbours split a shared
// edge at the same grid lines, intersections computed in a canonical edge order, so both sides get bitwise equal points), every
// triangle stays on its own plane, every attribute is interpolated barycentrically (normals renormalised). The geometry is
// swapped in like the sliced walls of refine.js (diet.js `pre`, restored LIFO after the build); the bake capture renders the
// restored originals. ?pmtess=0 = old.
const TESS_CACHE = new WeakMap();
export function tessellateBakeMeshes(ctx, pre, cams = []) {
  const P = ctx.params || new URLSearchParams();
  const on = P.has('pmtess') ? P.get('pmtess') !== '0' : P.get('pmground') === '1' || (GROUND_DEFAULT && P.get('pmground') !== '0');
  if (!on) return null;
  const t0 = performance.now();
  const cellV = parseFloat(P.get('pmtesscell'));
  const cell = Math.max(0.1, Math.min(2, Number.isFinite(cellV) ? cellV : 0.3));
  const maxEdge = 1.6 * cell, maxTris = 300000, reach = 45;
  const camPs = cams.filter((c) => c && c.isCamera).map((c) => { c.updateMatrixWorld(true); return c.getWorldPosition(new THREE.Vector3()); });
  const st = { cell, meshes: 0, trisIn: 0, trisOut: 0, skipped: 0, names: [], ms: 0 };
  const list = [];
  ctx.scene.traverseVisible((m) => {
    if (!m.isMesh || m.isInstancedMesh || m.isSkinnedMesh || Array.isArray(m.material)) return;
    const mat = m.material;
    if (!mat || mat.transparent || mat.map || mat.isShaderMaterial || mat.isRawShaderMaterial || mat.onBeforeCompile === THREE.Material.prototype.onBeforeCompile) return;
    if (!(mat.isMeshStandardMaterial || mat.isMeshPhysicalMaterial || mat.isMeshLambertMaterial || mat.isMeshPhongMaterial)) return;
    let r = m; while (r.parent && r.parent !== ctx.scene) r = r.parent;
    if (r.name === 'terrain') list.push(m);
  });
  const sph = new THREE.Sphere();
  for (const m of list) {
    const g = m.geometry;
    if (!g || !g.attributes || !g.attributes.position) continue;
    if (!g.boundingSphere) g.computeBoundingSphere();
    sph.copy(g.boundingSphere).applyMatrix4(m.matrixWorld);
    if (camPs.length && !camPs.some((p) => p.distanceTo(sph.center) - sph.radius < reach)) continue;
    let c = TESS_CACHE.get(m);
    const sig = m.matrixWorld.elements.join(',');
    if (!c || c.src !== g || c.cell !== cell || c.sig !== sig) {
      let sub = null;
      try { sub = tessGeometry(g, m.matrixWorld, cell, maxEdge, maxTris); } catch (e) { console.warn('[photomode] tessellate', m.name, e); sub = null; }
      c = { src: g, cell, sig, sub };
      TESS_CACHE.set(m, c);
    }
    if (!c.sub) { if (c.sub === false) st.skipped++; continue; }
    pre.push({ m, geometry: g, sub: c.sub });
    m.geometry = c.sub;
    st.meshes++; st.trisIn += (g.index ? g.index.count : g.attributes.position.count) / 3; st.trisOut += c.sub.index.count / 3;
    if (st.names.length < 8) st.names.push(m.name || m.uuid.slice(0, 8));
  }
  st.ms = Math.round(performance.now() - t0);
  return st;
}
/** grid-clipped copy of g (null: no triangle longer than maxEdge; false: too many output triangles) */
function tessGeometry(g, M, cell, maxEdge, maxTris) {
  const pa = g.attributes.position, nV = pa.count;
  const ix = g.index ? g.index.array : null, nTri = Math.floor((ix ? ix.length : nV) / 3);
  const e = M.elements;
  const WX = new Float64Array(nV), WZ = new Float64Array(nV), WY = new Float64Array(nV);
  for (let i = 0; i < nV; i++) {
    const x = pa.getX(i), y = pa.getY(i), z = pa.getZ(i);
    WX[i] = e[0] * x + e[4] * y + e[8] * z + e[12]; WY[i] = e[1] * x + e[5] * y + e[9] * z + e[13]; WZ[i] = e[2] * x + e[6] * y + e[10] * z + e[14];
  }
  const vi = (f, k) => (ix ? ix[f * 3 + k] : f * 3 + k);
  let long = false, est = 0;
  for (let f = 0; f < nTri; f++) {
    const a = vi(f, 0), b = vi(f, 1), c = vi(f, 2);
    const L = Math.max(Math.hypot(WX[b] - WX[a], WZ[b] - WZ[a]), Math.hypot(WX[c] - WX[b], WZ[c] - WZ[b]), Math.hypot(WX[a] - WX[c], WZ[a] - WZ[c]));
    if (L > maxEdge) long = true;
    const x0 = Math.min(WX[a], WX[b], WX[c]), x1 = Math.max(WX[a], WX[b], WX[c]), z0 = Math.min(WZ[a], WZ[b], WZ[c]), z1 = Math.max(WZ[a], WZ[b], WZ[c]);
    est += (Math.floor(x1 / cell) - Math.floor(x0 / cell) + 1) * (Math.floor(z1 / cell) - Math.floor(z0 / cell) + 1);
  }
  if (!long) return null;
  if (est > maxTris * 2) return false;
  const attrs = [];
  for (const [name, a] of Object.entries(g.attributes)) {
    if (a.isInterleavedBufferAttribute || a.isInstancedBufferAttribute) return false;   // keep the source untouched
    attrs.push({ name, a, sz: a.itemSize, out: [] });
  }
  const get = (a, i, k) => (k === 0 ? a.getX(i) : k === 1 ? a.getY(i) : k === 2 ? a.getZ(i) : a.getW(i));
  const vmap = new Map();
  const index = [];
  let nOut = 0;
  const vals = [];
  // a vertex of the source triangle tri at barycentric b3 (deduplicated by its quantised attribute values)
  const emit = (tri, b3) => {
    vals.length = 0;
    for (const A of attrs) {
      for (let k = 0; k < A.sz; k++) vals.push(b3[0] * get(A.a, tri[0], k) + b3[1] * get(A.a, tri[1], k) + b3[2] * get(A.a, tri[2], k));
      if (A.name === 'normal' && A.sz === 3) { const o = vals.length - 3, l = Math.hypot(vals[o], vals[o + 1], vals[o + 2]) || 1; vals[o] /= l; vals[o + 1] /= l; vals[o + 2] /= l; }
    }
    let key = '';
    for (let k = 0; k < vals.length; k++) key += Math.round(vals[k] * 1e5) + ',';
    let o = vmap.get(key);
    if (o === undefined) {
      o = nOut++; vmap.set(key, o);
      let q = 0;
      for (const A of attrs) for (let k = 0; k < A.sz; k++) A.out.push(vals[q++]);
    }
    return o;
  };
  // Sutherland-Hodgman against one axis-aligned line; intersections in a canonical edge order (lexicographic x, z)
  const isect = (p, q, axis, val) => {
    if (q.x < p.x || (q.x === p.x && q.z < p.z)) { const t = p; p = q; q = t; }
    const pv = axis ? p.z : p.x, qv = axis ? q.z : q.x;
    const t = (val - pv) / (qv - pv);
    return { x: axis ? p.x + (q.x - p.x) * t : val, z: axis ? val : p.z + (q.z - p.z) * t, b: [p.b[0] + (q.b[0] - p.b[0]) * t, p.b[1] + (q.b[1] - p.b[1]) * t, p.b[2] + (q.b[2] - p.b[2]) * t] };
  };
  const clip = (poly, axis, val, keepGreater) => {
    const out = [];
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i], q = poly[(i + 1) % poly.length];
      const pv = axis ? p.z : p.x, qv = axis ? q.z : q.x;
      const pin = keepGreater ? pv >= val : pv <= val, qin = keepGreater ? qv >= val : qv <= val;
      if (pin) out.push(p);
      if (pin !== qin) out.push(isect(p, q, axis, val));
    }
    return out;
  };
  for (let f = 0; f < nTri; f++) {
    const tri = [vi(f, 0), vi(f, 1), vi(f, 2)];
    const [a, b, c] = tri;
    const x0 = Math.min(WX[a], WX[b], WX[c]), x1 = Math.max(WX[a], WX[b], WX[c]), z0 = Math.min(WZ[a], WZ[b], WZ[c]), z1 = Math.max(WZ[a], WZ[b], WZ[c]);
    const i0 = Math.floor(x0 / cell), i1 = Math.floor(x1 / cell), j0 = Math.floor(z0 / cell), j1 = Math.floor(z1 / cell);
    // projected (xz) area vs 3-D area: (near) vertical triangles are not clipped in xz
    const ax3 = WX[b] - WX[a], ay3 = WY[b] - WY[a], az3 = WZ[b] - WZ[a], bx3 = WX[c] - WX[a], by3 = WY[c] - WY[a], bz3 = WZ[c] - WZ[a];
    const nyA = Math.abs(az3 * bx3 - ax3 * bz3), n3 = Math.hypot(ay3 * bz3 - az3 * by3, az3 * bx3 - ax3 * bz3, ax3 * by3 - ay3 * bx3);
    if ((i0 === i1 && j0 === j1) || nyA < 0.05 * n3 || n3 < 1e-12) { index.push(emit(tri, [1, 0, 0]), emit(tri, [0, 1, 0]), emit(tri, [0, 0, 1])); continue; }
    const base = [{ x: WX[a], z: WZ[a], b: [1, 0, 0] }, { x: WX[b], z: WZ[b], b: [0, 1, 0] }, { x: WX[c], z: WZ[c], b: [0, 0, 1] }];
    for (let i = i0; i <= i1; i++) {
      let col = clip(base, 0, i * cell, true); if (col.length < 3) continue;
      col = clip(col, 0, (i + 1) * cell, false); if (col.length < 3) continue;
      for (let j = j0; j <= j1; j++) {
        let poly = clip(col, 1, j * cell, true); if (poly.length < 3) continue;
        poly = clip(poly, 1, (j + 1) * cell, false); if (poly.length < 3) continue;
        let ar = 0;
        for (let k = 0; k < poly.length; k++) { const p = poly[k], q = poly[(k + 1) % poly.length]; ar += p.x * q.z - q.x * p.z; }
        if (Math.abs(ar) < 1e-9) continue;
        const ids = poly.map((p) => emit(tri, p.b));
        for (let k = 1; k + 1 < ids.length; k++) if (ids[0] !== ids[k] && ids[k] !== ids[k + 1] && ids[0] !== ids[k + 1]) index.push(ids[0], ids[k], ids[k + 1]);
      }
    }
    if (index.length / 3 > maxTris) return false;
  }
  const sub = new THREE.BufferGeometry();
  for (const A of attrs) sub.setAttribute(A.name, new THREE.BufferAttribute(new Float32Array(A.out), A.sz));
  sub.setIndex(nOut > 65535 ? new THREE.Uint32BufferAttribute(index, 1) : new THREE.Uint16BufferAttribute(index, 1));
  sub.computeBoundingBox(); sub.computeBoundingSphere();
  sub.name = (g.name || 'bake') + '_pmtess';
  sub.userData.pmTess = { cell, trisIn: nTri, trisOut: index.length / 3 };
  return sub;
}
