// MATERIAL LIBRARY — public API (contract). Implementation: GPU-baked procedural PBR textures.
//
//   const mats = await createMaterials(ctx);    // engine calls this once, sets ctx.mats
//   mats.get(name)            -> shared THREE.Material (do NOT mutate; clone if you must change it)
//   mats.clone(name, props)   -> new material instance with property overrides (keeps texture maps & patches).
//                                props may set colours as numbers/strings (e.g. { color: 0xb03020 }) and
//                                userData (e.g. { userData: { groundY: 0.45, streakTop: 4.0 } } for plaster).
//   mats.textures(name)       -> { map, normalMap, roughnessMap, aoMap, metalnessMap, orm, uvScale:[u,v], triplanar }
//   mats.applyWetness(material, { exposure: 'auto'|0..1, puddles: bool, porosity: 0..1, wetRough, roofGrowth: bool }) -> patches ANY
//        MeshStandard/Physical material for rain: darker albedo, lower roughness, water-film runnels on vertical
//        faces, puddles + ripple rings on up-facing surfaces, driven by ctx.env.uniforms (uWetness, uRain, uTime)
//        and the rain-occlusion map (sheltered = dry). Chains with existing onBeforeCompile patches (e.g. wind).
//   mats.has(name), mats.names
//
// UV convention: textures are authored for WORLD-SCALE UVs, 1 UV unit = 1 metre. Each entry's `uvScale` is the
// metres covered by one texture repeat (map.repeat = 1/uvScale is preset on every map — do not change it on the
// shared textures; scale your UVs instead). Wood: U runs ALONG the grain. Vertical surfaces: V points UP.
// Exceptions: stone_taihu / stone_yellow are TRIPLANAR in world space (UVs ignored); ceramic_bluewhite uses
// NORMALISED vessel UVs (LatheGeometry: u around 0..1, v foot->rim 0..1).
//
// Every map is mipmapped with max anisotropy. ORM packing: R = AO, G = roughness, B = metalness, A = height
// (A = translucency for paper_window / silk_lantern, which modulates their emissive glow).
// Library materials bind ONLY map + normalMap + roughnessMap(=ORM): AO and metalness are read from the same ORM
// texel inside the shader patch (no aoMap / metalnessMap sampler units), and the patch uses ALU noise, so a
// library material costs 3 texture units (+1 shared rain-occlusion map). textures(name).aoMap is still returned
// for modules building their own materials.
// Sky visibility (round 2): once the rain-occlusion map exists a sky-visibility VOLUME is baked (skyvis.js, L1 SH of
// the visible overcast sky on a 0.3 m grid). Library materials scale the sky IBL DIFFUSE term with it (shade under
// eaves / porches / indoors, ground bounce dimmed where the ground itself is covered) and attenuate sky REFLECTIONS
// with a reflected-ray march through the height map x the volume's directional term. Materials that bind >= 6 map
// slots themselves skip the volume sampler (texture-unit budget, see patch.js) and keep the ray march.
// Internal shader names other modules read (mlWP, mlWN, mlHeight, mlTriMap, mlUX/mlUY/mlUZ, mlTW, mlTA, mlTO,
// mlTri.w) are documented and kept stable in the patch.js header.
// Debug URL params: ?matdry=1 (library wetness off), ?matdebug=1 (wet / film / roughness as colour),
// ?matdebug=2 (sky visibility), ?noskyvis=1 (skip the volume bake), ?matboard=1 (material board at x 70..100).
// All OUTDOOR entries come pre-patched with applyWetness (exposure 'auto'), so the same material is wet in the
// rain and dry under eaves / indoors. Library materials also get a world-space macro variation (no visible tiling)
// and specular anti-aliasing from mip-averaged normals.
//
// ROUND 3 (full reference: docs/CONTRACT.md 11.8; GLSL in patch_r3.js; live demo ?matboard=1 at x 90..97, z 13):
//   mats.upgrade(material, { skyVis, detail, pom, sss, wear, wearPaths, aging }) -> material
//        opt-in for MODULE materials (chains with wetness / other patches). false removes a feature.
//        sss:    { mode: 'sheet' (leaves, paper, silk) | 'volume' (wax, jade), color, strength, thin, wrap, forward, power }
//                transmittance = albedo x color x strength; the indirect part is fed by fx gi probes (or sky visibility)
//        pom:    { depth (m), layers = 24, fade = 9, shadow = 0.75 }   height = roughnessMap.a (library ORM)
//        detail: 'stone'|'granite'|'tile'|'plaster'|'brick'|'wood'|'roof'|'metal'|'fabric' | { preset, scale }
//        wear:   { edge, curv, foot, footAmt, scratch, polish, tint, cavity, cavTone, cavRough, pathTone }
//        wearPaths: [{ a: [x, z], b: [x, z], w, k (+ polish / - dust), y: [min, max] }]  (<= 6, world XZ)
//        aging:  { soot, sootTop, skirting, hands, floorY }   (interior plaster: soot, 踢脚 grime, hand marks)
//   Per-material userData on clones: pomScale, detailScale, sss {..}, wear {..}, wearPaths [..], aging {..}, floorY,
//        slabVar (true | amount) + geometry attribute 'mlSlab' (0..1 per stone / slab / board): value, hue, roughness
//        and wetness / drying vary per piece.
//   Library entries ship with these preset (see each recipe's detail / pom / sss / wear / aging fields); 4K bakes
//   for the hero stones / tiles / plaster / roof; new entry 'pewter'. URL A/B: ?nopom ?nodetail ?nosss ?nowear.
//
// ROUND 4 DE-PERFECTION (deperf.js; reference docs/CONTRACT.md 11.8 'De-perfection helpers'; demo ?matboard=1 row z ~17.5):
//   geometry = mats.edges(geometry, { angle = 30 })  -> 'mlEdge' attribute (signed metre distances to crease lines). USE THE
//        RETURNED GEOMETRY (indexed -> non-indexed). Any material with `edge` then shows bevel highlights on convex arrises,
//        worn / chipped arrises, dirt in concave creases, hand-height polish, step-nosing wear. Inert without the attribute.
//   mats.upgrade(m, { edge: preset | {..}, grime: preset | {..}, handZones: [{ c:[x,y,z], r, k, tone }] })
//        edge presets: stone granite brick tile plaster wood woodOut furniture lacquer metal roof
//        grime presets: wall paving ground woodOut timber roof interior goods (run-off streaks under copings, splash band
//        above the real ground, AO/cavity dirt, moss in cracks, dust on high sheltered ledges, wind-collected leaf litter)
//   per clone: userData.edge {..}, userData.grime {..}, userData.handZones [..]. Library entries carry both (no extra programs).
//   mats.deperf: { edges, jitter(geo,{amp,scale,seed}), sag(geo,{axis,amount}), jitterInstances(mesh,{pos,rot,scale,seed}),
//        boxUV(geo), chamferBox(w,h,d,{r,seg}), EDGE_PRESETS, GRIME_PRESETS }.  URL A/B: ?nodeperf ?noedge ?nogrime ?nolitter
//   Debug: ?matdebug=3 shows the edge distances (R convex band, G valid gradient, B concave band).
//
// ROUND 5 (materials owner, 2026-10-15):
//   * Wet model, rain film on exposed FLAT TOPS (detail #3, art #4/#5): in steady rain an exposed up-facing top soaks
//     fully, loses a little more albedo under the film (light stone more: Lekner-Dorf), goes to its top roughness and holds
//     a near-mirror film in tooling hollows, settled / dished centres (> 5-16 cm from every convex arris when the geometry
//     has mats.edges()) and concave joints (darker), with rain rings < 7 m. Per material (uniform mlWet2, no new
//     program): mats.applyWetness(m, { ..., top: 0..1, topDark, topRough, filmRough }) or recipe wet fields; defaults
//     from wetRough (top = 1 for wetRough <= 0.3 fading to 0 at 0.45; topRough = wetRough + 0.06). Library: granite
//     topRough 0.3 (porosity 0.8, topDark 0.3), bluestone 0.16 (porosity 0.7, topDark 0.2), roof_tile top 0.
//     Risers / walls keep the r3 satin damp model; drying after the rain keeps the per-stone ramp.
//   * Wet stone entries carry userData.avgRoughness = their rain-top roughness (granite 0.27, bluestone 0.16, pebble 0.2,
//     paving_brick 0.24, icecrack 0.19): fx ssr traces the wet state; its resolve fades SSR out where a pixel is rougher.
//   * Puddle materials (MLIB_PUDDLES) also mirror the ground planar reflection in the rain FILM near y = uGroundReflY;
//     outside the rendered planar window mlPud is cleared so fx ssr resolves the puddle (no black env puddles).
//   * material.userData.wetTop = { top, topRough, filmRough, wetRough } (plain numbers) on every wet material: photo mode /
//     ssr can read the rain-film state without parsing the shader.
//   * mats.edges(): vertex-adjacent crease lines that cut a triangle are rejected (curved members: no dashed 'stitch'
//     line inside the arrises); mlEdge.w = 2 + member width (two opposite parallel convex creases, 52 = none) and the
//     EDGE bevel radius is capped at 0.28 x width (narrow bars / rafters are no longer pillowed). Presets: chip 0 on
//     plaster / wood / woodOut (chips only on granite, brick, stone; tile 0.25, roof 0.3).
//   * plaster_white cracks: open, tapering, meandering single segments (no closed Voronoi cells), half the darkening.
import * as THREE from 'three';
import { Baker } from './baker.js';
import { fetchJSON, loadKTX2 } from '../core/baked.js';
import { makePatch, wetTopParams } from './patch.js';
import { createSkyVis } from './skyvis.js';
import { computeEdges, jitter, sag, boxUV, chamferBox, jitterInstances, EDGE_PRESETS, GRIME_PRESETS } from './deperf.js';
import { WOOD } from './recipes_wood.js';
import { STONE } from './recipes_stone.js';
import { GOODS } from './recipes_goods.js';

/** name -> description (the look and the mapping convention). */
export const CATALOG = {
  // ---------------- timber (栗壳色 chestnut-lacquered fir/pine typical of Suzhou halls). U = along grain.
  wood_frame:      'Structural timber: columns, beams, purlins. 栗壳色 chestnut lacquer over fir: long warped grain along U, rings, pores, knots, fine checks, worn/flaked lacquer patches. Wet-patched (exposed parts only). uvScale 2m.',
  wood_rafter:     'Rafters 椽, 望板 & thin members: same family, darker, smoke-stained, duller. uvScale 1m.',
  wood_lattice:    'Window/door lattice & joinery: 栗壳色, finer grain, hand-polished. uvScale 0.5m.',
  wood_panel:      'Board panels (裙板, 屏门, 板壁): flat-sawn boards 0.25m wide (seams every 0.25m in V, running along U), cathedral figure, lacquer. uvScale 1m.',
  wood_floor:      'Interior floorboards: aged, waxed mid-brown 杉木 fir, boards 0.222m wide along U, mostly rift / quarter-sawn straight grain (some low-contrast flat-sawn boards), +-15% tone per board, staggered butt joints, nails at 0.5m joists, wax & dirt packed in the joints, dents, scratches. uvScale 2m.',
  wood_exterior:   'Weathered exterior wood (railings, 美人靠, bridge rails, posts): silvered grey-brown, raised grain, open checks, water stains, lichen. Wet-patched. uvScale 1m.',
  wood_huanghuali: 'Furniture 黄花梨: honey-amber, desaturated amber-brown; fine, mostly straight grain with 水波纹 undulation, line clusters and long darker colour streaks, rare soft 鬼脸 eyes. Waxed satin (light clearcoat) + anisotropyMap from interlocked fibre bands => subtle chatoyant shimmer. Use color 0xffffff (the recipe is already the target colour). uvScale 0.5m.',
  wood_zitan:      'Furniture 紫檀: near-black purple-brown, hair-fine 牛毛纹 grain, rare 金星 flecks, visible polish (clearcoat 0.5), faint anisotropy. uvScale 0.5m.',
  wood_jumu:       'Furniture 榉木: warm reddish-tan, flat-sawn boards 0.25m wide (V) with subtle 宝塔纹 stacked cathedral arches along U, ring-porous earlywood, fine ray flecks, oiled (low clearcoat), anisotropyMap. uvScale 1.0m (U) x 0.5m (V).',
  wood_bamboo:     'Bamboo cane (furniture, fences): yellowed green-tan, nodes every ~0.33m along U (V around the cane), fibres, mildew spots. Wet-patched. uvScale 1m.',
  // ---------------- masonry & stone
  plaster_white:   'Exterior lime plaster 粉墙: off-white, LOW contrast: trowel facets, hairline map cracks, soft-edged patch repairs, small flakes, faint vertical run-off (V up). By WORLD height (userData.groundY, default 0): rising damp + green-black algae band at the foot, pale efflorescence just above it, splash grime; long streaks + grimy lip below userData.streakTop (wall top / coping, m). Wet-patched (porosity 0.38). uvScale 4m.',
  plaster_interior:'Interior lime plaster: clean warm white, subtle trowel facets, faint dust. uvScale 3m.',
  brick_grey:      '青砖 grey fired brick, running bond 0.24x0.053m (course 0.0625m, 4 bricks/m) with recessed lime joints, chipped arrises, pits, efflorescence, mossy joints; low algae band by world height. Wet-patched (+puddles if laid flat). uvScale 1m.',
  floor_tile:      '方砖 / 金砖 interior square clay tiles 0.40m: uniform dark blue-grey (per-tile tone only 0.96-1.04, no light tiles), tiles differ in POLISH (roughness 0.36-0.52), fine clay mottling, traffic polish, joint & rim grime, per-tile tilt (broken reflections), rare chips / hairline cracks, 1.4mm joints. Grid origin at UV (0,0). uvScale 2.4m (6x6 tiles).',
  roof_tile:       '蝴蝶瓦 for CORRUGATED roof sheets: U across the slope, lane pitch 0.24m (U=0 cover-tile 盖瓦 crest, U=0.12 pan-tile 底瓦 trough, cover edges at U≈±0.072); V DOWN-slope (increasing toward the eave), course step 0.065m showing each tile\'s lower edge, independent course offset per lane. Per-tile and per-course value jitter, ~3% lighter replacement tiles, soot / run-off streaks down-slope. Moss & lichen are placed in the SHADER by large world masks (eave & ridge proximity from the rain-occlusion map, north slopes, broad patches) x ORM.b growth potential (pans, under-laps). Any tile material can get the same growth with mats.applyWetness(m, { roofGrowth: true }). Wet-patched (no puddles). uvScale 1.92m (U) x 2.08m (V).',
  stone_granite:   '金山石 granite (steps, 阶沿石, column bases, bridge slabs): warm mid grey (~0.33 linear), fine LOW-contrast speckle (biotite dark grey, not black), 剁斧 axe-dressed striations along U (4.5mm pitch, broken strokes), softened worn areas, light grime, sparse dark lichen. World-height damp ramp + algae band near userData.groundY (default 0) and at the pond waterline. Wet: porosity 0.65 (soaked albedo x~0.32), wet roughness 0.1, puddles mirroring the ground reflection. uvScale 1.5m.',
  stone_bluestone: '青石 blue-grey fine limestone paving: honed (not sandy), subtle wavy laminations, crinoid fossil discs / rings and shell hash, sparse calcite veins, pale weathering bloom, pits; darkens strongly when wet (porosity 0.6, wet roughness 0.08) + puddles; damp / algae band near ground and water. uvScale 1.5m.',
  stone_taihu:     '太湖石 lake rock, TRIPLANAR world-space (no UVs needed): pale grey limestone (~0.45 linear), LOW-contrast macro staining, vertical solution flutes, sparse soft cups, thin dark water streaks running down from cavities, pale and grey-green lichen; moss in up-facing hollows (wide eroded edges). Wet-patched (rock faces stay wet from run-off) + small puddles in hollows. uvScale 2m. Internal shader names: see patch.js header (mlTriMap, mlUX/mlUY/mlUZ, mlTW, mlTA, mlTri.w).',
  stone_yellow:    '黄石 yellow sandstone, TRIPLANAR world-space: dominant horizontal bedding (irregular beds 8-30cm, differential weathering, recessed dark partings), sparse vertical joints, darker less-saturated ochre with a grey weathering rind and iron run-off; top faces sampled blurred (bedding planes read as mottled surfaces). Moss on tops. Wet-patched. uvScale 2m.',
  pebble_mosaic:   '花街铺地 pebble mosaic: 古钱/海棠 pattern (0.3m motif) of tile-shard outlines filled with black pebble petals and grey-white pebble ground, square coin holes, mossy mortar. Wet-patched + puddles. uvScale 1.2m.',
  gravel:          'Fine gravel / crushed stone for path edges. Wet-patched + puddles. uvScale 1m.',
  // ---------------- ground
  soil:            'Dark damp garden soil with crumbs, stones, layered leaf litter, twigs, moss specks. Wet-patched + puddles. uvScale 3m.',
  moss:            'Thick cushion moss, deep to yellow green, velvety (sheen). Wet-patched. uvScale 1m.',
  mud:             'Pond-edge silt/mud, olive-brown, ripples, organic stains, drying cracks. Wet-patched + puddles. uvScale 2m.',
  // ---------------- extra paving (optional)
  paving_brick:    'EXTRA 席纹 basket-weave paving of grey bricks on edge (0.24m squares of 4 bricks, alternating). Wet-patched + puddles. uvScale 1.44m.',
  paving_icecrack: 'EXTRA 冰裂纹 ice-crack paving: irregular polygonal grey/blue stone slabs (~0.4m), mossy joints. Wet-patched + puddles. uvScale 2.4m.',
  // ---------------- interior goods
  paper_window:    '窗纸 mulberry window paper: daytime albedo ~0.6 linear warm grey (not cream), visible formation clouds, long bast fibres / fibre clumps and sparse bark specks, soft sheen (MeshPhysical); emissive-ready (warm emissive colour preset, intensity 0; ORM.a translucency modulates the glow). DoubleSide. uvScale 0.5m.',
  silk_lantern:    'Lantern silk: woven ivory silk (or cinnabar via clone color), sheen, emissive-ready (translucency modulates glow). DoubleSide. uvScale 0.3m.',
  fabric_silk:     'Bed curtain gauze 帐幔 (纱): pale celadon-ivory open plain weave, 0.625mm pitch with real holes in map.a (textures().alphaMap = the same coverage as RGB), faint barre bands, sheen, low specular. Default: blended (transparent, depthWrite false, opacity 0.9) with opacity rising toward grazing angles so folds read as fabric; for a cut-out version clone with { alphaHash: true, transparent: false, depthWrite: true }. DoubleSide. uvScale 0.25m.',
  fabric_brocade:  'Cushion brocade 锦: deep indigo twill with gold 团花 roundels and blue petals, sheen. uvScale 0.3m.',
  ceramic_celadon: '青瓷 celadon glaze: jade-green, glossy clearcoat, two-scale crackle. uvScale 0.2m.',
  ceramic_bluewhite:'青花 blue-and-white porcelain, NORMALISED vessel UVs (u around 0..1, v foot->rim 0..1): foot lotus panels, scrolling lotus body, ruyi collar, neck wave band, heaped cobalt. Glossy clearcoat.',
  ceramic_white:   '白瓷: warm ivory-white glaze, glossy clearcoat. uvScale 0.2m.',
  bronze:          'Patinated bronze (incense burner): dark brown patina, malachite green crust, worn bright metal. uvScale 0.6m.',
  brass:           'Old brass fittings (hinges, pulls, 面叶, basin): F0 ~(0.78,0.62,0.36) on handled spots, brown tarnish, patina speckle, roughness 0.3-0.6, dark recesses (wear.cavity). uvScale 0.6m.',
  iron:            'Old wrought iron (door rings, nails): dark metal with rust patches and pits. Wet-patched. uvScale 0.6m.',
  lacquer_black:   'Black lacquer (guqin, trays): deep glossy black (clearcoat) with 蛇腹断 transverse cracks across U + fine net, worn spots. uvScale 0.5m.',
  lacquer_red:     'Cinnabar lacquer: deep red, glossy clearcoat, faint crack net, worn spots to black. uvScale 0.5m.',
  ink_stone:       'Inkstone 端砚: dark purple-grey stone, 石眼 eyes, specks, smooth. uvScale 0.3m.',
  paper_plain:     'Xuan paper / book paper: warm ivory, matte, fibres, foxing. DoubleSide. uvScale 0.5m.',
  jade:            'Jade: pale green-white with cotton clouds, waxy (clearcoat + sheen). uvScale 0.2m.',
  candle:          'Wax candle body: warm white (red via clone color), waxy sheen, drip streaks (V up). uvScale 0.2m.',
  pewter:          '锡 pewter (r3; Ming altar sets, candlesticks, tea caddies): soft grey metal, dull oxidised patches, pits, scratches; recesses dark (wear.cavity). uvScale 0.6m.',
};

/** Flat fallback colours (used if a recipe fails to compile). */
const FALLBACK = {
  wood_frame: [0x4a2e1e, 0.55], wood_rafter: [0x3d2619, 0.6], wood_lattice: [0x52321f, 0.5], wood_panel: [0x4b2f1f, 0.5],
  wood_floor: [0x6a4a33, 0.45], wood_exterior: [0x5e5148, 0.8], wood_huanghuali: [0x9a6430, 0.4], wood_zitan: [0x2a1714, 0.35],
  wood_jumu: [0x8a4f2e, 0.45], wood_bamboo: [0xa89a62, 0.5], plaster_white: [0xe8e4da, 0.9], plaster_interior: [0xefebe2, 0.9],
  brick_grey: [0x6e6e6a, 0.85], floor_tile: [0x4b4b49, 0.55], roof_tile: [0x3c3d3e, 0.75], stone_granite: [0x9a9993, 0.75],
  stone_bluestone: [0x5d6366, 0.7], stone_taihu: [0xa4a39b, 0.85], stone_yellow: [0x8f7650, 0.85], pebble_mosaic: [0x7a7a74, 0.7],
  gravel: [0x86837a, 0.9], soil: [0x3b3125, 0.95], moss: [0x3e5a22, 0.9], mud: [0x4a4430, 0.8], paper_window: [0xefe6d2, 0.9],
  silk_lantern: [0xf2e2c0, 0.8], fabric_silk: [0xd9e2d6, 0.7], fabric_brocade: [0x3a3150, 0.7], ceramic_celadon: [0x8fb39a, 0.15],
  ceramic_bluewhite: [0xe9edf0, 0.12], ceramic_white: [0xf2efe6, 0.12], bronze: [0x5a4a32, 0.45, 1], brass: [0xb08a40, 0.35, 1],
  iron: [0x2e2a28, 0.6, 1], lacquer_black: [0x0c0b0b, 0.18], lacquer_red: [0x7a1610, 0.2], ink_stone: [0x2e2830, 0.4],
  paper_plain: [0xeee3c8, 0.9], jade: [0xc8d8b8, 0.3], candle: [0xf0e6d0, 0.5], paving_brick: [0x6a6a66, 0.85], paving_icecrack: [0x77787a, 0.7],
  pewter: [0x9a9a96, 0.45, 1],
};

const RECIPES = { ...WOOD, ...STONE, ...GOODS };

// Round-4 de-perfection defaults per library entry: [edge preset | object | null, grime preset | object | null]
// (EDGE acts only on geometry carrying the 'mlEdge' attribute from mats.edges(); GRIME is world-space, always on).
const DEPERF = {
  wood_frame: ['wood', 'timber'], wood_rafter: ['wood', 'timber'], wood_lattice: ['wood', 'timber'], wood_panel: ['wood', 'timber'],
  wood_floor: ['wood', { preset: 'interior', dust: 0.2 }], wood_exterior: ['woodOut', 'woodOut'], wood_bamboo: ['woodOut', 'woodOut'],
  wood_huanghuali: ['furniture', 'goods'], wood_zitan: ['furniture', 'goods'], wood_jumu: ['furniture', 'goods'],
  plaster_white: ['plaster', 'wall'], plaster_interior: ['plaster', 'interior'], brick_grey: ['brick', 'wall'],
  floor_tile: ['tile', 'interior'], roof_tile: ['roof', 'roof'],
  stone_granite: ['granite', 'paving'], stone_bluestone: ['stone', 'paving'], pebble_mosaic: ['stone', 'paving'],
  paving_brick: ['brick', 'paving'], paving_icecrack: ['stone', 'paving'],
  gravel: [null, 'ground'], soil: [null, { preset: 'ground', density: 0.5 }], moss: [null, { preset: 'ground', density: 0.35 }], mud: [null, { preset: 'ground', density: 0.3 }],
  bronze: ['metal', 'goods'], brass: ['metal', 'goods'], pewter: ['metal', 'goods'], iron: ['metal', { preset: 'goods', cavity: 0.6 }],
  lacquer_black: ['lacquer', 'goods'], lacquer_red: [{ preset: 'lacquer', tint: [0.42, 0.36, 0.34] }, 'goods'],
  ink_stone: [{ preset: 'stone', r: 0.003, chip: 0.1 }, 'goods'],
  ceramic_celadon: [{ preset: 'tile', r: 0.002, chip: 0.15, wear: 0.1 }, null], ceramic_white: [{ preset: 'tile', r: 0.002, chip: 0.15, wear: 0.1 }, null],
  ceramic_bluewhite: [{ preset: 'tile', r: 0.002, chip: 0.1, wear: 0.08 }, null],
};

// r5: plain-number copy of the rain-film parameters (mlWet2) for the FX layer: { top, topRough, filmRough, wetRough }
function wetTopHint(w) { const v = wetTopParams(w); return { top: +v.x.toFixed(3), topRough: +v.z.toFixed(3), filmRough: +v.w.toFixed(3), wetRough: w.wetRough ?? 0.2 }; }

function seedOf(name) { let h = 2166136261 >>> 0; for (let i = 0; i < name.length; i++) { h ^= name.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0) % 997 + 1; }

function setProps(m, props) {
  for (const [k, v] of Object.entries(props || {})) {
    if (k === 'userData') { Object.assign(m.userData, v); continue; }
    const cur = m[k];
    if (cur && cur.isColor && !(v && v.isColor)) cur.set(v);
    else if (cur && cur.isVector2 && Array.isArray(v)) cur.set(v[0], v[1]);
    else m[k] = v;
  }
  m.needsUpdate = true;
}

export async function createMaterials(ctx) {
  const { renderer } = ctx;
  const T0 = performance.now();
  const env = ctx.env.uniforms;
  const sky = createSkyVis(ctx);
  const Q = ctx.quality || {};
  const shared = {
    noise: { value: ctx.noiseTexture }, wetGlobal: { value: 1 }, waterY: ctx.layout?.WATER_Y ?? -0.55, sky,
    lodDist: { value: Q.shaderLodDist ?? 0 },
    fastWet: !!(Q.zeroLossOpt && (Q.id === 'low' || Q.id === 'medium')),
  };
  if (ctx.params?.has('matdry')) shared.wetGlobal.value = 0;
  if (ctx.params?.has('matdebug')) shared.debug = parseInt(ctx.params.get('matdebug'), 10) || 1;   // debug view: 1 wet/film/rough, 2 sky visibility   // debug: library wetness off (compare dry / wet)
  // r3 A/B switches: ?nopom=1 ?nodetail=1 ?nosss=1 ?nowear=1 (library entries only)
  const dbgOff = {
    pom: !!ctx.params?.has('nopom') || Q.pom === false,
    detail: !!ctx.params?.has('nodetail') || Q.detail === false,
    sss: !!ctx.params?.has('nosss') || Q.sss === false,
    wear: !!ctx.params?.has('nowear') || Q.wear === false,
  };
  const dpAll = !!ctx.params?.has('nodeperf');
  Object.assign(dbgOff, {
    edge: dpAll || !!ctx.params?.has('noedge') || Q.edge === false,
    grime: dpAll || !!ctx.params?.has('nogrime') || Q.grime === false,
    litter: !!ctx.params?.has('nolitter') || Q.grime === false,
  });
  const dpGrime = (g) => (!g || dbgOff.grime ? null : dbgOff.litter ? { ...(typeof g === 'string' ? { preset: g } : g), litter: 0 } : g);
  const dpEdge = (e) => (!e || dbgOff.edge ? null : e);
  const state = new WeakMap();           // material -> { cfg, foreign }
  const cache = new Map();
  const texSets = {};
  const failed = new Set();

  // ------------------------------------------------------------------ bake (programs compiled up front in parallel; textures rendered lazily)
  // Shader compilation dominates cost, so every recipe program is linked at startup (KHR_parallel_shader_compile).
  // A material's textures are rendered on its first get/clone/textures call (~2-10 ms each), so entries that no
  // module uses never allocate VRAM. ?matprof bakes everything eagerly and logs per-recipe timings.
  const entries = Object.keys(CATALOG).filter((n) => RECIPES[n]).map((n) => ({ name: n, seed: seedOf(n), ...RECIPES[n] }));
  const bakedManifest = ctx.params?.get('nobake') === '1' ? null : await fetchJSON('./baked/mats/manifest.json');
  let baker = null, byName = new Map();
  let bakeMs = 0, gbufTimer = 0;
  if (bakedManifest) {
    const tK = performance.now();
    const list = entries.filter((e) => bakedManifest[e.name]);
    const CONC = 8;
    let idx = 0;
    const worker = async () => {
      while (idx < list.length) {
        const e = list[idx++];
        const bm = bakedManifest[e.name];
        const rep = e.uv === 'normalized' ? [1, 1] : [1 / e.scale[0], 1 / e.scale[1]];
        const out = { rts: [] };
        await Promise.all(Object.entries(bm.maps).map(async ([k, fn]) => {
          out[k] = await loadKTX2(renderer, './baked/mats/' + fn, { srgb: k === 'map', repeat: rep, anisotropy: Q.aniso ?? 8 });
          out[k].name = e.name + ':' + k;
        }));
        if (out.orm) out.orm.userData.mlibHeight = !bm.auxAlpha;
        texSets[e.name] = out;
      }
    };
    await Promise.all(Array.from({ length: CONC }, worker));
    bakeMs = performance.now() - tK;
    console.log(`[mats] loaded ${list.length} pre-baked KTX2/BC7 material sets in ${Math.round(bakeMs)} ms`);
  } else {
    baker = new Baker(renderer);
    byName = new Map(entries.map((e) => [e.name, { e, rm: baker.recipeMaterial(e) }]));
    try { await baker.compileAll([...byName.values()].map((x) => x.rm)); } catch (e) { console.warn('[mats] parallel compile failed, compiling on demand', e); }
  }
  const T1 = performance.now();
  const px = new Uint8Array(4);
  function ensureBaked(name, prof) {
    if (texSets[name] || failed.has(name)) return;
    const rec = byName.get(name);
    if (!rec || !baker) return;
    const { e, rm } = rec;
    const prevRT = renderer.getRenderTarget();
    const tb = performance.now();
    try {
      const t = baker.bake(e, rm);
      if (prof) renderer.readRenderTargetPixels(t.rts[2], 0, 0, 1, 1, px);
      const prog = renderer.properties.get(rm).currentProgram;
      if (prog && prog.diagnostics && prog.diagnostics.runnable === false) { failed.add(name); console.error('[mats] recipe shader failed:', name); t.rts.forEach((rt) => rt.dispose()); }
      else {
        const rep = e.uv === 'normalized' ? [1, 1] : [1 / e.scale[0], 1 / e.scale[1]];
        for (const k of ['map', 'normalMap', 'orm', 'alphaMap', 'anisoMap']) if (t[k]) t[k].repeat.set(rep[0], rep[1]);
        texSets[name] = t;
      }
    } catch (err) { failed.add(name); console.error('[mats] bake failed', name, err); }
    renderer.setRenderTarget(prevRT);
    rm.dispose();
    const dt = performance.now() - tb; bakeMs += dt;
    if (prof) prof.push(name + ':' + Math.round(dt));
    clearTimeout(gbufTimer);                                   // free the scratch g-buffers once baking goes quiet
    gbufTimer = setTimeout(() => baker.dispose(), 6000);
  }
  const prof = ctx.params?.has('matprof') ? [] : null;
  if (prof) for (const n of byName.keys()) ensureBaked(n, prof);
  const T2 = performance.now();

  // Per-frame hook (first call = all modules built): bake the sky-visibility volume over the next frames and
  // release every recipe / finalize program that is still alive (they count toward renderer.info.programs;
  // a material requested later simply recompiles its bake program on demand).
  let progsReleased = false;
  const noSky = !!ctx.params?.has('noskyvis') || Q.skyVis === false;
  ctx.onUpdate?.(() => {
    if (!noSky) sky.tick();
    if (Q.zeroLossOpt && Q.shaderLodDist > 0) shared.lodDist.value = Q.shaderLodDist * (ctx.lodScale || 1);
    if (!progsReleased) {
      progsReleased = true;
      for (const { rm } of byName.values()) rm.dispose();
      if (baker) { baker.finalMat.dispose(); baker.dispose(); }
    }
  });

  // ------------------------------------------------------------------ patches
  // r3b: LIVE hooks. The functions installed on a material read the CURRENT patch from `state` at compile time, so a
  // later mats.upgrade() only swaps the patch: hooks that a module chained AFTER our attach (patchPolish, patchTransmit,
  // wear patches ...) wrap a live hook and are kept (stage-A upgrade() replaced onBeforeCompile and dropped them).
  const defOBC = THREE.Material.prototype.onBeforeCompile, defKey = THREE.Material.prototype.customProgramCacheKey;
  function liveObc(owner) {
    const f = function (shader, r) {
      const mm = this && this.isMaterial ? this : owner;
      const st = state.get(mm) || state.get(owner);
      if (!st) return;
      if (st.fobc) st.fobc.call(mm, shader, r);
      st.p.obc.call(mm, shader, r);
    };
    f.__mlLive = true;
    return f;
  }
  function liveKey(owner) {
    const f = function () {
      const mm = this && this.isMaterial ? this : owner;
      const st = state.get(mm) || state.get(owner);
      if (!st) return '';
      return (st.fkey ? st.fkey.call(mm) : st.fkeyStr) + '|' + st.p.keyFor(mm);
    };
    f.__mlLive = true;
    return f;
  }
  function attachPatch(m, cfg, foreign) {
    const p = makePatch(cfg, env, shared);
    const fobc = foreign && foreign.obc && foreign.obc !== defOBC && !foreign.obc.__mlLive ? foreign.obc : null;
    const fkey = foreign?.key && foreign.key !== defKey && !foreign.key.__mlLive ? foreign.key : null;
    const fkeyStr = !fkey && fobc ? fobc.toString() : '';
    const prev = state.get(m);
    const st = { cfg, foreign, p, fobc, fkey, fkeyStr, obc: prev?.obc || null, key: prev?.key || null };
    state.set(m, st);
    // a function that is neither ours nor the default, set after our previous attach = a module chain around our live hook
    const chainedO = !!prev && m.onBeforeCompile !== prev.obc && m.onBeforeCompile !== defOBC && !m.onBeforeCompile?.__mlLive;
    const chainedK = !!prev && m.customProgramCacheKey !== prev.key && m.customProgramCacheKey !== defKey && !m.customProgramCacheKey?.__mlLive;
    if (!chainedO) { st.obc = liveObc(m); m.onBeforeCompile = st.obc; }
    if (!chainedK) { st.key = liveKey(m); m.customProgramCacheKey = st.key; }
    return m;
  }

  function make(name) {
    ensureBaked(name);
    const e = RECIPES[name];
    const t = texSets[name];
    if (!e || !t) {
      const f = FALLBACK[name] || [0x808080, 0.7];
      const m = new THREE.MeshStandardMaterial({ color: f[0], roughness: f[1], metalness: f[2] || 0, name });
      if (/paper|silk|fabric/.test(name)) m.side = THREE.DoubleSide;
      if (e?.wet) attachPatch(m, { wet: { exposure: 'auto', ...e.wet } });
      return m;
    }
    const physical = !!(e.mat?.physical || e.physical);
    const Ctor = physical ? THREE.MeshPhysicalMaterial : THREE.MeshStandardMaterial;
    const params = { name, roughness: 1, metalness: e.metal ? 1 : 0 };
    if (!e.tri) {
      // AO (R) and metalness (B) are read from the same ORM texel in the shader patch: one sampler instead of three
      params.map = t.map; params.normalMap = t.normalMap; params.roughnessMap = t.orm;
    }
    if (e.mat?.side === 'double') params.side = THREE.DoubleSide;
    Object.assign(params, e.mat?.props || {});
    const m = new Ctor(params);
    if (e.mat?.ccNormal && physical) m.clearcoatNormalMap = t.normalMap;
    if (e.aniso && physical && t.anisoMap) m.anisotropyMap = t.anisoMap;
    const cfg = {
      wet: e.wet ? { exposure: 'auto', ...e.wet } : null,
      macro: e.macro || null,
      tri: e.tri ? { scale: e.scale, map: t.map, normalMap: t.normalMap, orm: t.orm, sharp: 5, topBias: e.topBias || 0 } : null,
      rockMoss: e.rockMoss || 0,
      algae: e.algae || null,
      roof: !!e.roof && !e.tri, roofPot: !!e.roof && !e.tri,
      gauze: !!e.gauze,
      toksvig: !e.tri,
      transl: !!e.transl,
      heightTex: !!(e.wet && !e.tri),
      ormAO: !e.tri, ormMetal: !!e.metal && !e.tri,
      skyVis: true,
      // round 3: micro detail, parallax occlusion (depth = baked height range x e.pom), translucency / SSS, furniture wear
      detail: (!dbgOff.detail && e.detail) || null,
      pom: e.pom && !e.tri && !dbgOff.pom ? { depth: ((e.fin?.hr?.[1] ?? 0.005) - (e.fin?.hr?.[0] ?? -0.005)) * (e.pom.scale ?? e.pom), ...(typeof e.pom === 'object' ? e.pom : {}), ...(Q.pomLayers ? { layers: Q.pomLayers } : {}) } : null,
      sss: (!dbgOff.sss && e.sss) || null,
      wear: (!dbgOff.wear && e.wear) || null,
      aging: e.aging || null,
      // round 4: de-perfection (edge = needs mats.edges() geometry; grime = world-space weathering)
      edge: e.tri ? null : dpEdge(e.edge ?? DEPERF[name]?.[0]),
      grime: dpGrime(e.grime ?? DEPERF[name]?.[1]),
    };
    attachPatch(m, cfg);
    if (e.sss && e.sss.mode !== 'volume') m.userData.translucency = e.sss.hint ?? Math.min(1, e.sss.strength ?? 0.5);
    if (e.metal) m.userData.metal = true;
    if (e.ud) Object.assign(m.userData, e.ud);            // hints for the FX layer (prepassNormalMap, avgRoughness, ...)
    if (cfg.wet) m.userData.wetTop = wetTopHint(cfg.wet);   // r5: rain-film hint for photo mode / ssr (top strength, roughness)
    return m;
  }

  // ------------------------------------------------------------------ public API
  const lib = {
    names: Object.keys(CATALOG),
    has: (n) => n in CATALOG,
    get(n) {
      if (!cache.has(n)) {
        if (!(n in CATALOG)) console.warn('[mats] unknown material', n);
        cache.set(n, make(n));
      }
      return cache.get(n);
    },
    clone(n, props = {}) {
      const base = lib.get(n);
      const m = base.clone();
      m.onBeforeCompile = base.onBeforeCompile;
      m.customProgramCacheKey = base.customProgramCacheKey;
      if (state.has(base)) state.set(m, state.get(base));
      if (base.clearcoatNormalMap) m.clearcoatNormalMap = base.clearcoatNormalMap;
      setProps(m, props);
      return m;
    },
    textures(n) {
      ensureBaked(n);
      const t = texSets[n]; const e = RECIPES[n];
      if (!t) { const m = lib.get(n); return { map: m.map, normalMap: m.normalMap, roughnessMap: m.roughnessMap, aoMap: m.aoMap, metalnessMap: m.metalnessMap, orm: null, uvScale: [1, 1], triplanar: false }; }
      return { map: t.map, normalMap: t.normalMap, roughnessMap: t.orm, aoMap: t.orm, metalnessMap: e.metal ? t.orm : null, orm: t.orm, alphaMap: t.alphaMap || null, anisotropyMap: t.anisoMap || null, uvScale: e.uv === 'normalized' ? [1, 1] : e.scale.slice(), triplanar: !!e.tri };
    },
    applyWetness(material, opts = {}) {
      if (!material || !material.isMeshStandardMaterial) { console.warn('[mats] applyWetness needs a MeshStandard/Physical material', material?.type); return material; }
      const por = opts.porosity ?? 0.5;
      const wet = {
        exposure: opts.exposure ?? 'auto', puddles: !!opts.puddles, porosity: por,
        wetRough: opts.wetRough ?? (por > 0.7 ? 0.3 : 0.14), puddleAmount: opts.puddleAmount ?? (opts.puddles ? 0.8 : 0),
      };
      for (const k of ['top', 'topDark', 'topRough', 'filmRough']) if (opts[k] !== undefined) wet[k] = opts[k];   // r5 rain film on tops
      const st = state.get(material);
      const hasH = !!material.roughnessMap?.userData?.mlibHeight;
      const roof = opts.roofGrowth ? { roof: true, roofPot: !!st?.cfg?.roofPot } : {};
      if (st) attachPatch(material, { ...st.cfg, wet, heightTex: ((wet.puddles || st.cfg.roof) && hasH && !st.cfg.tri) || false, ...roof }, st.foreign);
      else attachPatch(material, { wet, heightTex: (wet.puddles || !!opts.roofGrowth) && hasH, ...roof }, { obc: material.onBeforeCompile, key: material.customProgramCacheKey });
      material.userData.wetTop = wetTopHint(wet);
      material.needsUpdate = true;
      return material;
    },
    /**
     * Round-3 upgrade of ANY MeshStandard/Physical material (library clone or module-owned), chainable with wetness:
     *   skyVis: bool (default true for module materials: sky IBL diffuse x baked sky visibility -> rear halves of rooms darker)
     *   detail: 'stone'|'granite'|'tile'|'plaster'|'brick'|'wood'|'roof'|'metal'|'fabric' | { preset, scale } | [8 numbers]
     *   pom:    { depth (m), layers=24, fade=9 (m), shadow=0.75 }  needs the height in roughnessMap.a (library ORM) and a
     *           shared UV transform for map / normalMap / roughnessMap
     *   sss:    { mode: 'sheet'|'volume', color, strength, thin, wrap, forward, power }  (see patch_r3.js)
     *   wear:   { edge, curv, foot, footAmt, scratch, polish, tint, paths }  wearPaths: [{ a:[x,z], b:[x,z], w, k, y:[min,max] }]
     *   edge:   (round 4) 'stone'|'granite'|'brick'|'tile'|'plaster'|'wood'|'woodOut'|'furniture'|'lacquer'|'metal'|'roof'
     *           | { preset, r, bevel, wear, chip, tint, rough, dirtR, dirtTone, dirt, hand, handTone, nose, dirtRough }
     *           -> needs geometry from mats.edges(geometry)
     *   grime:  (round 4) 'wall'|'paving'|'ground'|'woodOut'|'timber'|'roof'|'interior'|'goods'
     *           | { preset, streak, splash, cavity, moss, dust, litter, density, leaf }
     *   handZones: (round 4) [{ c: [x, y, z], r (m), k (0..1 polish + grease), tone (albedo x, default 0.85) }] (<= 4)
     * Pass false / null to remove a feature. Returns the material.
     */
    upgrade(material, opts = {}) {
      if (!material || !material.isMeshStandardMaterial) { console.warn('[mats] upgrade needs a MeshStandard/Physical material', material?.type); return material; }
      const st = state.get(material);
      const cfg = st ? { ...st.cfg } : {};
      if (opts.skyVis !== undefined) cfg.skyVis = !!opts.skyVis; else if (!st) cfg.skyVis = true;
      if (opts.detail !== undefined) cfg.detail = opts.detail || null;
      if (opts.pom !== undefined) cfg.pom = opts.pom ? { depth: 0.004, ...(typeof opts.pom === 'object' ? opts.pom : {}) } : null;
      if (opts.sss !== undefined) cfg.sss = opts.sss || null;
      if (opts.aging !== undefined) cfg.aging = opts.aging ? { ...(typeof opts.aging === 'object' ? opts.aging : {}) } : null;
      if (opts.wear !== undefined || opts.wearPaths) {
        cfg.wear = opts.wear === false || opts.wear === null ? null : { ...(cfg.wear || {}), ...(opts.wear || {}) };
        if (cfg.wear && opts.wearPaths) cfg.wear.paths = opts.wearPaths;
      }
      if (opts.edge !== undefined) cfg.edge = dpEdge(opts.edge);
      if (opts.grime !== undefined) cfg.grime = dpGrime(opts.grime);
      if (opts.handZones) { if (!cfg.grime) cfg.grime = dpGrime({ preset: 'goods', dust: 0, cavity: 0 }); if (cfg.grime) cfg.grime = { ...(typeof cfg.grime === 'string' ? { preset: cfg.grime } : cfg.grime), handZones: opts.handZones }; }
      if (cfg.pom && !material.roughnessMap) console.warn('[mats] upgrade: pom needs roughnessMap (height in .a) on', material.name);
      attachPatch(material, cfg, st ? st.foreign : { obc: material.onBeforeCompile, key: material.customProgramCacheKey });
      if (cfg.sss && cfg.sss.mode !== 'volume' && material.userData.translucency === undefined) material.userData.translucency = Math.min(1, cfg.sss.strength ?? 0.5);
      material.needsUpdate = true;
      return material;
    },
    /** Round 4: crease-distance attribute for the EDGE shading (bevel highlight, worn / chipped arrises, crease dirt).
     *  Returns the geometry to use (indexed input is converted to non-indexed). See deperf.js computeEdges. */
    edges: (geometry, opts) => computeEdges(geometry, opts),
    /** Round 4 de-perfection helpers (deterministic): see deperf.js. */
    deperf: { edges: computeEdges, jitter, sag, boxUV, chamferBox, jitterInstances, EDGE_PRESETS, GRIME_PRESETS, off: dbgOff },
    /** Pre-drain sky-visibility 3D volume bake behind the loading screen (eliminates early-frame stalls). */
    finishSkyVis() { if (noSky) return; let n = 0; while (!sky.done && n++ < 16) sky.tick(); },
    _debug: { wetGlobal: shared.wetGlobal, failed, get bakeMs() { return Math.round(bakeMs); }, compileMs: 0, get baked() { return Object.keys(texSets).length; }, get bakedNames() { return Object.keys(texSets); } },
  };
  lib._debug.compileMs = Math.round(T1 - T0);
  if (prof) console.log('[mats] per-recipe ms ' + prof.join(' '));
  console.log(`[mats] ${entries.length} recipe programs compiled in ${Math.round(T1 - T0)} ms (textures bake lazily on first use${prof ? `; eager bake ${Math.round(T2 - T1)} ms` : ''})${failed.size ? ', FAILED: ' + [...failed].join(',') : ''}`);
  // Debug material board: the engine discovers modules through a build-time glob, so a newly added module file
  // is only picked up after a dev-server restart. Until then the library builds the board itself (guarded).
  // matboard stripped in portable edition
  return lib;
}
