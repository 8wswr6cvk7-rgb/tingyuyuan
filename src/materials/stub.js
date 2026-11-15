// FALLBACK stub material library (flat colours). Used automatically if src/materials/index.js fails to load. Do not edit.
//
//   const mats = await createMaterials(ctx);    // engine calls this once, sets ctx.mats
//   mats.get(name)            -> shared THREE.Material (do NOT mutate; clone if you must change it)
//   mats.clone(name, props)   -> new material instance with property overrides (keeps texture maps & patches)
//   mats.textures(name)       -> { map, normalMap, roughnessMap, aoMap, ... } of a catalog entry
//   mats.applyWetness(material, { exposure: 'auto'|0..1, puddles: bool }) -> patches ANY standard
//        material for rain: darker albedo, lower roughness, puddles + ripples on up-facing surfaces,
//        driven by ctx.env.uniforms (uWetness, uRain, uTime) and the rain-occlusion map (sheltered = dry).
//   mats.has(name)
//
// UV convention: textures are authored for WORLD-SCALE UVs, 1 UV unit = 1 metre, unless the
// entry says otherwise (see `uvScale` metres per texture repeat). Geometry builders should emit
// UVs in metres (e.g. along grain for wood: u = along length, v = around/across).
//
// Wetness: all OUTDOOR entries come pre-patched with applyWetness (exposure 'auto' uses the rain
// occlusion map, so the same material is wet in the rain and dry under eaves / indoors).
// Interior-only entries are not patched.
import * as THREE from 'three';

/** name -> description (the look the implementation must achieve). */
export const CATALOG = {
  // ---------------- timber (栗壳色 chestnut-lacquered fir/pine typical of Suzhou halls)
  wood_frame:      'Structural timber: columns, beams, purlins. Chestnut-brown 栗壳色 tung-oil/lacquer over fir; long grain along U, worn edges, faint checks/cracks, slight sheen. uvScale 2m.',
  wood_rafter:     'Rafters 椽 & thin members: same family, slightly darker/duller, smoke-darkened. uvScale 1m.',
  wood_lattice:    'Window/door lattice & joinery: 栗壳色, finer grain, more polished from hands, lighter edges. uvScale 0.5m.',
  wood_panel:      'Flat board panels (裙板, 屏门, 板壁): planed boards with visible board seams every ~0.25m along U, lacquer. uvScale 1m.',
  wood_floor:      'Interior floorboards: warm mid-brown, wide boards (~0.22m) along U, worn traffic paths, waxed. uvScale 2m.',
  wood_exterior:   'Weathered exterior wood (railings, 美人靠, bridge rails): greyed brown, raised grain, water stains. Wet-patched. uvScale 1m.',
  wood_huanghuali: 'Furniture 黄花梨: honey-amber with dark ghost-face figure, waxed satin. uvScale 0.5m.',
  wood_zitan:      'Furniture 紫檀: near-black purple-brown, very fine, polished. uvScale 0.5m.',
  wood_jumu:       'Furniture 榉木 (Suzhou beech): warm reddish-tan, pronounced flame/"宝塔纹", oiled. uvScale 0.5m.',
  wood_bamboo:     'Bamboo cane (furniture, fences): yellowed green-tan with nodes every ~0.3m along U. uvScale 1m.',
  // ---------------- masonry & stone
  plaster_white:   'Exterior lime plaster 粉墙: off-white, rain streaks & grey water stains from the top, green-black algae/moss creeping up the bottom 0.4m (world y), patchy repairs. Wet-patched. uvScale 4m.',
  plaster_interior:'Interior lime plaster: clean warm white, very subtle trowel texture. uvScale 3m.',
  brick_grey:      '青砖 grey fired brick, running bond 0.24x0.053 m bricks + lime joints, chipped, mossy joints. Wet-patched. uvScale 1m.',
  floor_tile:      '方砖 interior square clay tiles 0.40 m, dark grey, polished by use (lower roughness), fine joints. uvScale 0.8m (2x2 tiles).',
  roof_tile:       '蝴蝶瓦 small grey clay roof tiles (for flat-mapped roof sheets): rows along V (down-slope), each tile overlap step ~0.07 m visible, lichen/moss spots. Wet-patched. uvScale 1m.',
  stone_granite:   '金山石 granite slabs (steps, 阶沿石, column bases, bridge): light grey speckled, tooled surface, worn smooth edges. Wet-patched. uvScale 1.5m.',
  stone_bluestone: '青石 blue-grey limestone paving slabs: smooth, dark when wet, subtle fossil specks, edge chips. Wet-patched. uvScale 1.5m.',
  stone_taihu:     '太湖石 lake rock: pale grey limestone, pitted/eroded, dark water stains in cavities, moss in crevices (up-facing). Wet-patched. Use with triplanar or noise UVs. uvScale 2m.',
  stone_yellow:    '黄石 yellow sandstone blocks (banks, hill): ochre-brown, blocky strata, dark lichen. Wet-patched. uvScale 2m.',
  pebble_mosaic:   '花街铺地 pebble mosaic: grey/black/white river pebbles set on edge in patterns (e.g. 海棠/万字/冰纹) with tile-shard outlines. Wet-patched. uvScale 1.2m.',
  gravel:          'Fine gravel / crushed stone for path edges. Wet-patched. uvScale 1m.',
  // ---------------- ground
  soil:            'Dark damp garden soil with leaf litter. Wet-patched. uvScale 3m.',
  moss:            'Thick cushion moss, deep green, velvety. Wet-patched. uvScale 1m.',
  mud:             'Pond-edge silt/mud, olive-brown. uvScale 2m.',
  // ---------------- interior goods
  paper_window:    '窗纸 / 明瓦 translucent window paper: warm off-white, slightly fibrous; emissive-ready (lights module drives emissive at night). DoubleSide.',
  silk_lantern:    'Lantern silk/paper: warm ivory (or cinnabar via clone color), translucent look, emissive-ready. DoubleSide.',
  fabric_silk:     'Bed curtain / gauze (帐幔): pale celadon-white silk gauze, soft sheen, slightly transparent. DoubleSide.',
  fabric_brocade:  'Cushion brocade: deep indigo/maroon with small woven pattern. uvScale 0.3m.',
  ceramic_celadon: '青瓷 celadon glaze: jade-green, glossy, fine crackle. uvScale 0.2m.',
  ceramic_bluewhite:'青花 blue-and-white porcelain: white glaze with cobalt brush patterns (procedural). Glossy.',
  ceramic_white:   '白瓷: warm white glaze, glossy.',
  bronze:          'Patinated bronze (incense burner): dark brown-green with worn bright edges, metal.',
  brass:           'Brass fittings (hinges, pulls, basin): warm yellow metal, tarnished.',
  iron:            'Old wrought iron (door rings, nails): dark, rusty.',
  lacquer_black:   'Black lacquer (guqin, trays): deep glossy black with fine 断纹 cracks.',
  lacquer_red:     'Cinnabar lacquer: deep red, glossy.',
  ink_stone:       'Inkstone 端砚: dark purple-grey stone, smooth.',
  paper_plain:     'Xuan paper / book paper: warm ivory, matte. DoubleSide.',
  jade:            'Jade: translucent pale green-white, waxy.',
  candle:          'Wax candle body: warm white/red, waxy translucent look.',
};

/** Fallback colours for the stub implementation. */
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
  paper_plain: [0xeee3c8, 0.9], jade: [0xc8d8b8, 0.3], candle: [0xf0e6d0, 0.5],
};

/** Stub implementation (replaced by the materials module). Flat colours, same API. */
export async function createMaterials(ctx) {
  const cache = new Map();
  const make = (name) => {
    const f = FALLBACK[name] || [0xff00ff, 0.5];
    const m = new THREE.MeshStandardMaterial({ color: f[0], roughness: f[1], metalness: f[2] || 0, name });
    if (/paper|silk|fabric/.test(name)) m.side = THREE.DoubleSide;
    return m;
  };
  const lib = {
    names: Object.keys(CATALOG),
    has: (n) => n in CATALOG,
    get(n) { if (!cache.has(n)) { if (!(n in CATALOG)) console.warn('[mats] unknown material', n); cache.set(n, make(n)); } return cache.get(n); },
    clone(n, props = {}) { const m = lib.get(n).clone(); Object.assign(m, props); return m; },
    textures(n) { const m = lib.get(n); return { map: m.map, normalMap: m.normalMap, roughnessMap: m.roughnessMap, aoMap: m.aoMap }; },
    applyWetness(m) { return m; },
  };
  return lib;
}
