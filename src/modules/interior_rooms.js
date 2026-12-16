// 书房 + 卧房: furnishing and lighting of the study (east bay) and bedroom (west bay) of 听雨堂.
// Ming furniture after the surveyed pieces (黄花梨 / 紫檀 / 榉木, with joint grime and hand-polish), a scholar's
// desk in use (open book, 笔洗, 臂搁, 墨床), books, guqin, a handscroll and 如意 on the 榻; 架子床 with a woven
// gauze 帐 hooked back in swags, 香囊, open 妝奩, folded robe; oil lamp, silk lanterns and a candle as the only
// lights (interior, 4-5 m reach, static soft cube shadows). All geometry merged per material per room
// (interior_rooms/kit.js Batch); 4 shader configurations in all (see makeMaterials).
import * as THREE from 'three';
import { Batch, M, tint, makeWarp } from './interior_rooms/kit.js';
import * as T from './interior_rooms/tex.js';
import { softBox } from './interior_rooms/textiles.js';
import { buildStudy } from './interior_rooms/study.js';
import { buildBedroom } from './interior_rooms/bedroom.js';
import { makeFlame } from './interior_rooms/goods.js';
import { woodWear, gauzePatch, solidTex, setWear, lin } from './interior_rooms/wear.js';
import { makeSmoke } from './interior_rooms/fx.js';
import { buildDebugShell } from './interior_rooms/shell.js';

export const meta = { name: 'interior_rooms', label: '书房卧房', order: 40 };

async function makeMaterials(ctx) {
  const { mats } = ctx;
  // r5 (CONTRACT 11.9): canvas textures are painted in separate tasks, never one long main-thread stretch
  const Y = ctx.yield ? () => ctx.yield() : () => Promise.resolve();
  // the library bakes a texture set on its first use: pull ours in one task each (shared with other modules: cached)
  for (const n of ['wood_huanghuali', 'wood_zitan', 'wood_jumu', 'bronze', 'brass', 'ceramic_celadon', 'ceramic_white', 'ceramic_bluewhite', 'ink_stone', 'lacquer_black', 'lacquer_red', 'candle', 'fabric_brocade']) {
    if (!mats.has || mats.has(n)) mats.textures(n);
    await Y();
  }
  // Program economy (each distinct shader configuration costs a program; the engine's pre-compile adds a second,
  // screen-target variant of each). The whole module uses FOUR configurations:
  //  PHYS  our physical set-up (clearcoat + sheen, map / normal / ORM, wear patch) on library-baked textures:
  //        all woods, ceramics, lacquer, ink stone, jade, the qin, bronze/brass, textiles, candle wax;
  //  STD   one MeshStandardMaterial set-up (map + normal + emissive maps, vertex colours, FrontSide): paper,
  //        books, paintings, lantern silk, flames, water and every vertex-colour tinted small part;
  //  GAUZE the bed curtains;  SMOKE the incense thread.
  // Double-sided parts get duplicated back faces instead of side: DoubleSide (which would be another program).
  const WHITE = solidTex(255, 255, 255), FLAT = solidTex(128, 128, 255, false);
  const std = (o) => new THREE.MeshStandardMaterial({ roughness: 0.6, metalness: 0, vertexColors: true, emissive: 0x000000, ...o, map: o.map || WHITE, normalMap: o.normalMap || FLAT, emissiveMap: o.emissiveMap || WHITE });
  const ds = (m) => { m.userData.irDS = true; return m; };
  const tex = (t, rep) => { if (rep) t.repeat.set(rep, rep); return t; };
  const A0 = {};
  /** PHYS material: our own physical set-up (clearcoat + sheen, map / normal / ORM as roughness+metalness map,
   *  ORM ambient occlusion, Toksvig, wear) on the library-baked textures of `texFrom` (default 黄花梨). Built from
   *  scratch rather than cloned, so it never depends on the library's shader patch internals. */
  // r3b: library round-3 features on our own programs (mats.upgrade chains after the wear patch). Every PHYS
  // material gets the world-space micro-detail layer (preset values are per-material uniforms, so all PHYS stay on
  // ONE program); wax and jade add volume SSS (one more program); paper / silk STD sheets get sheet SSS. Sky
  // visibility stays off: interior albedos were tuned under fx gi, which already shades the rear of the rooms.
  const libUp = !!mats.upgrade && !ctx.params.has('irnolib');
  const up = (m, o) => (libUp ? mats.upgrade(m, { skyVis: false, ...o }) : m);
  const DET = {
    wood: { preset: 'wood', scale: 1.0 }, metal: { preset: 'metal', scale: 1.0 }, fabric: { preset: 'fabric', scale: 1.3 },
    stone: { preset: 'stone', scale: 0.6 }, glaze: { preset: 'tile', scale: 0.35 }, lacquer: { preset: 'tile', scale: 0.5 }, wax: { preset: 'fabric', scale: 0.8 },
  };
  const SCR = { wood: 0.7, lacquer: 0.9, metal: 0.5, glaze: 0.25 };   // r3b hairline scratches (library wear, roughness only, < 2.5 m)
  const phys = (name, props = {}, texFrom = null, member = false, det = 'wood', sss = null) => {
    const t = mats.textures(texFrom || 'wood_huanghuali');
    const { color, sheenColor, map, ...rest } = props;
    const m = new THREE.MeshPhysicalMaterial({
      // r3b: metalness is read from the ORM texel already fetched for roughness (wear.js), not through a second
      // sampler: one texture unit fewer per material (the full scene at dusk hit the 16-unit limit somewhere)
      name, map: map || t.map, normalMap: t.normalMap, roughnessMap: t.roughnessMap,
      roughness: 1.0, metalness: 1.0, clearcoat: 0.06, clearcoatRoughness: 0.5, sheen: 0.002, sheenRoughness: 0.6, ...rest,
    });
    m.color.set(color ?? 0xffffff); m.sheenColor.set(sheenColor ?? 0xffffff);
    woodWear(m, 0.45, true);
    m.userData.irMember = member;
    up(m, { detail: DET[det] || DET.wood, wear: { edge: 0, foot: 0, polish: 0, scratch: SCR[det] ?? 0 }, ...(sss ? { sss } : {}) });
    return m;
  };
  const woodTex = (name, from, props) => phys(name, { roughness: 1.2, clearcoatRoughness: 0.5, ...props }, from, true);
  const qhTex = T.qinghua(83, { circ: 1.257, bands: [[2 / 7, 3 / 7, 0.113, 'petals'], [3 / 7, 4 / 7, 0.18, 'scroll'], [4 / 7, 5 / 7, 0.1, 'wave']] });   // 青花 for the 画缸 (r5)
  await Y();
  const W = {
    // 黄花梨 honey-amber · 紫檀 near-black purple-brown · 榉木 warm reddish-brown (clearly told apart)
    // r3: albedo normalised onto measured targets (the texture mean is mapped onto `alb`), figure contrast reduced,
    // +-6 % per-member tint, polished arrises; satin wax (low, rough clearcoat) instead of a plastic sheen
    // r5 (audit arch#3 / detail#18): 黄花梨 was pale honey with even straight grain (new beech): albedo redder and a
    // little darker (in-render lit faces ~(120-135, 78-88, 42-50) sRGB by day), boards differ more (+-10 %), sparse
    // 鬼脸 eyes, open pores, dark end grain, darker glossier amber 包浆 on arms / edges (wear.js uIrKnot)
    hhl: setWear(woodTex('ir_hhl', null, { clearcoat: 0.05, clearcoatRoughness: 0.55 }), { alb: lin(0x583418), fig: 1.6, tint: 0.1, edge: 1, avgRoughness: 0.45, knots: [0.12, 0.11, 0.85, 0.5] }),
    zitan: setWear(woodTex('ir_zitan', 'wood_zitan', { roughness: 1.35, clearcoat: 0.08, clearcoatRoughness: 0.5 }), { alb: lin(0x2b1a17), fig: 0.8, tint: 0.06, edge: 1, avgRoughness: 0.4 }),
    // r5 (audit detail#18): the 宝塔纹 figure read as one giant printed cathedral on the 顶箱柜 doors: lower contrast
    // (the door panels are also book-matched at a smaller figure scale, furniture.js wardrobe)
    jumu: setWear(woodTex('ir_jumu', 'wood_jumu', { clearcoat: 0.05, clearcoatRoughness: 0.55 }), { alb: lin(0x684432), fig: 0.72, tint: 0.08, edge: 1, avgRoughness: 0.5, knots: [0, 0.1, 0, 0.35] }),
    // metals: aged bronze (warm brown, 'pig-liver' tarnish) and low-saturation brass, tarnished in clouds and
    // speckles, bright only on handled edges
    bronze: setWear(phys('ir_bronze', { roughness: 1.15, clearcoat: 0.12, clearcoatRoughness: 0.4 }, 'bronze', false, 'metal'), { alb: [0.15, 0.075, 0.042], fig: 1, edge: 1, patina: 0.45, avgRoughness: 0.42 }),   // 宣德 'pig-liver' patina: dark reddish brown, waxed
    brass: setWear(phys('ir_brass', { roughness: 1.3, clearcoat: 0.002 }, 'brass', false, 'metal'), { alb: [0.6, 0.47, 0.28], fig: 0.45, edge: 1.4, patina: 0.45, avgRoughness: 0.45 }),   // r5: patina 0.6 -> 0.45 with soft clouds (no camouflage speckle)
    celadon: phys('ir_celadon', { clearcoat: 0.7, clearcoatRoughness: 0.1 }, 'ceramic_celadon', false, 'glaze'),
    white: phys('ir_white', { color: 0xe8e4da, clearcoat: 0.55, clearcoatRoughness: 0.14 }, 'ceramic_white', false, 'glaze'),
    // r5 (audit detail#20): our own Xuande-style 青花 (heaped-and-piled cobalt, iron spots, bleed, bubbled bluish glaze,
    // tex.js qinghua; bands laid out for the 画缸 profile segments) instead of the library's vector-like pattern; glaze
    // ground ~0.7 linear albedo, softer gloss
    bwJar: phys('ir_bluewhite', { map: qhTex, color: 0xf2f5f6, clearcoat: 0.6, clearcoatRoughness: 0.11 }, 'ceramic_bluewhite', false, 'glaze'),
    inkstone: setWear(phys('ir_inkstone', { clearcoat: 0.2, clearcoatRoughness: 0.35 }, 'ink_stone', false, 'stone'), { alb: lin(0x4f4247), fig: 1, edge: 1, avgRoughness: 0.4 }),   // 端石: purple-grey
    jade: phys('ir_jade', { color: 0xdfe6d0, clearcoat: 0.25, clearcoatRoughness: 0.3, roughness: 1.2, sheen: 0.4, sheenRoughness: 0.6, sheenColor: 0xd8e6cc }, 'ceramic_celadon', false, 'glaze', { mode: 'volume', color: 0xd6efc4, strength: 0.7, thin: 0.55, wrap: 0.6 }),
    lacBlack: phys('ir_lacBlack', { color: 0x161210, clearcoat: 1.0, clearcoatRoughness: 0.14 }, 'lacquer_black', false, 'lacquer'),
    lacRed: phys('ir_lacRed', { color: 0xffffff, clearcoat: 1.0, clearcoatRoughness: 0.16 }, 'lacquer_red', false, 'lacquer'),
    candleRed: setWear(phys('ir_candle', { clearcoat: 0.002, sheen: 0.35, sheenRoughness: 0.5, sheenColor: 0xfff2dd }, 'candle', false, 'wax', { mode: 'volume', color: 0xff9a70, strength: 0.22, thin: 0.35, wrap: 0.4 }), { alb: lin(0x86281c), fig: 0.5, avgRoughness: 0.5 }),   // cinnabar wax
  };
  // r3b lived-in: dust on the high tops and the low stretchers, lower parts darker (setWear dust [high, low, darken])
  // r5 (audit detail#18, speckled brass plates): the library brass normal map's pits glint as bright dots on flat plates
  W.brass.normalScale.set(0.3, 0.3);
  for (const m of [W.hhl, W.zitan, W.jumu]) setWear(m, { dust: [0.9, 0.4, 0.16] });
  for (const m of [W.lacBlack, W.lacRed, W.celadon, W.white, W.bwJar, W.bronze, W.brass]) setWear(m, { dust: [0.7, 0, 0] });
  await Y();
  W.bambooFine = setWear(woodTex('ir_bamboo', null, { clearcoat: 0.05 }), { alb: lin(0x9c7a4a), fig: 0.55, tint: 0.05, edge: 1, avgRoughness: 0.45 });   // aged bamboo (honey, not orange)
  W.bwSmall = W.bwJar;
  // textiles: brocade weave normal / ORM carrying our own woven patterns, silk sheen, no coat
  const cloth = (name, map, o = {}) => phys(name, { map, color: o.color ?? 0xffffff, clearcoat: 0.002, clearcoatRoughness: 1, sheen: o.sheen ?? 0.7, sheenRoughness: o.sheenRoughness ?? 0.5, sheenColor: o.sheenColor ?? 0xb0a890, roughness: o.roughness ?? 1.0 }, 'fabric_brocade', false, 'fabric');
  // r5 (audit detail#20): the library brocade read as a saturated, perfectly tiled print: our own muted, unevenly dyed
  // and sun-faded roundel brocade (motifs jittered in strength), piping added on the 榻 cushion (study.js)
  W.cushion = cloth('ir_brocade', tex(T.satinPattern(37, '#4b4b57', '#9a8c6c', { n: 5, alpha: 0.3, jit: true, fade: 0.16 }), 3.0), { color: 0xa8a0a0, sheen: 1.0, sheenRoughness: 0.45, sheenColor: 0x9a8a70 });
  W.cushionB = cloth('ir_brocadeB', null, { color: 0x9a6a5a, sheen: 1.0, sheenRoughness: 0.45, sheenColor: 0x9a8a70 });
  // r3: brocade desaturated (aged, sat on): mean mapped onto a muted indigo / rust, pattern contrast softened
  setWear(W.cushion, { alb: lin(0x56545e), fig: 0.9 }); setWear(W.cushionB, { alb: lin(0x6e463a), fig: 0.55 });
  await Y();
  const sat = (seed, base, motif, o, rep = 2.8) => tex(T.satinPattern(seed, base, motif, o), rep);
  W.quilt = cloth('ir_quilt', sat(3, '#2e434c', '#a8946a', { n: 4, alpha: 0.2, jit: true, fade: 0.14 }, 1.6), { sheenColor: 0x7f98a4 });
  W.quiltLining = cloth('ir_quilt2', tex(T.plainCloth(7, '#6c3a2e'), 4), { sheen: 0.6, sheenColor: 0xc09080 });
  W.pillow = cloth('ir_pillow', sat(5, '#7c2b22', '#d4a85e', { n: 3, alpha: 0.4 }, 4), { sheen: 1, sheenRoughness: 0.35, sheenColor: 0xe8b0a0 });
  await Y();
  W.robe = ds(cloth('ir_robe', sat(13, '#7d8c96', '#a5b2b8', { n: 5, alpha: 0.22 }, 2.4), { sheen: 0.9, sheenRoughness: 0.45, sheenColor: 0xc8d4dc }));
  W.mattress = cloth('ir_mattress', tex(T.plainCloth(11, '#3c4a5e'), 4), { sheen: 0.2 });
  await Y();
  W.towel = ds(cloth('ir_towel', tex(T.plainCloth(17, '#e2dccb', { stripes: '#3a4e78', mottle: 0.05 }), 2.8), { sheen: 0.1, sheenRoughness: 0.9 }));
  W.throwCloth = cloth('ir_throw', tex(T.plainCloth(19, '#8a7a5c'), 3), { sheen: 0.25, sheenRoughness: 0.8 });
  await Y();
  W.pillowEnd = W.valance = ds(cloth('ir_embroidery', T.embroidery(), { sheen: 0.5, sheenColor: 0xd8c090 }));
  W.sachet = cloth('ir_sachet', sat(29, '#8a2a20', '#d9b460', { n: 2, alpha: 0.55 }, 18), { sheen: 0.8, sheenColor: 0xf0b0a0 });
  // gauze 纱帐: woven alpha, BLENDED (r3: alpha-to-coverage had no MSAA to resolve into under the FX composer, so it
  // stippled, and the prepass drew it opaque -> AO / contact blotches). Blended, depth-write off, hidden from the
  // prepass; the layers of one 帐 are similar enough in colour that intra-mesh order does not show. Matte silk.
  await Y();
  const gz = T.gauzeWeave();
  const gauze = (name, opacity, color) => gauzePatch(new THREE.MeshPhysicalMaterial({
    name, map: gz.map, alphaMap: gz.alpha, color, opacity, transparent: true, depthWrite: false, side: THREE.DoubleSide,
    roughness: 0.9, metalness: 0, specularIntensity: 0.12, sheen: 0.35, sheenRoughness: 0.75, sheenColor: new THREE.Color(0xfff6e4),
  }));
  W.silk = gauze('ir_gauze', 0.66, 0xe6dfcc);
  W.silkHeavy = gauze('ir_gauzeHeavy', 0.72, 0xe2dac6);
  // the qin: our lacquer-crack map and ORM on the PHYS program
  await Y();
  const qin = T.qinLacquer();
  W.qinTop = phys('ir_qin', { map: qin.map, color: 0xffffff, roughness: 1.4, clearcoat: 0.14, clearcoatRoughness: 0.5 }, 'lacquer_black', false, 'lacquer');
  W.qinTop.roughnessMap = qin.orm;
  // ---- painted / woven textures (STD)
  await Y();
  const cane = T.caneWeave(); tex(cane.map, 12.5);
  W.cane = std({ name: 'ir_cane', map: cane.map, color: 0xb59670, roughness: 0.62 });   // r3b: aged honey cane, not new cream
  await Y();
  const bmat = T.bambooMat(); tex(bmat.map, 5);
  W.mat = std({ name: 'ir_mat', map: bmat.map, roughness: 0.5 });
  await Y();
  W.paperCalli = ds(std({ name: 'ir_calligraphy', map: T.calligraphySheet(), color: 0xcfc4ad, roughness: 0.92 }));   // r3b: warmer 宣纸 ivory
  await Y();
  { const pr = T.practiceSheets(); W.practice = ds(std({ name: 'ir_practicePaper', map: pr.tex, color: 0xcdc1a8, roughness: 0.93 })); A0.practice = pr; }
  await Y();
  { const ft = T.feltTex(); ft.repeat.set(1 / 0.8, 1 / 0.5); ft.offset.set(0.5, 0.5); W.feltCloth = std({ name: 'ir_felt', map: ft, roughness: 0.97 }); }
  await Y();
  W.bambooCarve = std({ name: 'ir_bambooCarve', map: T.bambooCarving(), roughness: 0.5 });
  await Y();
  W.scroll = std({ name: 'ir_scroll', map: T.hangingScroll(), color: 0xe4e0d8, roughness: 0.82 });
  await Y();
  const atlas = T.bookAtlas();
  W.books = std({ name: 'ir_books', map: atlas.tex, roughness: 0.86 });
  await Y();
  W.openBook = ds(std({ name: 'ir_openBook', map: T.openBookSpread(), color: 0xf2ece0, roughness: 0.9 }));
  await Y();
  W.screenSilk = ds(std({ name: 'ir_screenSilk', map: T.screenSilk(41), roughness: 0.8 }));
  await Y();
  W.hengpi = std({ name: 'ir_hengpi', map: T.screenSilk(57), roughness: 0.82 });
  W.fanSilk = W.screenSilk;
  // r3b: paper and silk are thin sheets: light from behind (window, lamp, gi) shows through; fibre micro-detail
  const SHEET = (strength, color = 0xfff0d8) => ({ mode: 'sheet', color, strength, forward: 0.45, power: 6 });
  const sheetDet = { preset: 'fabric', scale: 0.7 };
  for (const [m, s] of [[W.paperCalli, 0.6], [W.practice, 0.6], [W.openBook, 0.55], [W.scroll, 0.25], [W.screenSilk, 0.6], [W.hengpi, 0.4]]) up(m, { detail: sheetDet, sss: SHEET(s) });
  up(W.silk, { sss: SHEET(0.5, 0xfff4e2) }); up(W.silkHeavy, { sss: SHEET(0.45, 0xfff4e2) });
  W.water = std({ name: 'ir_water', color: 0x252a26, roughness: 0.03 });
  // ---- small solids: vertex-colour tints of a few shared bases (one draw call per base, all the same program)
  const base = {
    matte: std({ name: 'ir_miscMatte', roughness: 0.85 }),
    satin: std({ name: 'ir_miscSatin', roughness: 0.42 }),
    gloss: std({ name: 'ir_miscGloss', roughness: 0.2 }),
    wet: std({ name: 'ir_miscWet', roughness: 0.035 }),
    clothDS: ds(std({ name: 'ir_miscCloth', roughness: 0.8 })),
    metal: std({ name: 'ir_miscMetal', roughness: 0.16, metalness: 1 }),
  };
  Object.assign(W, {
    hairInk: tint(base.satin, 0x121110), hairWhite: tint(base.matte, 0xc9b896), hornDark: tint(base.gloss, 0x1f1813),
    inkWet: tint(base.wet, 0x040405), inkDry: tint(base.matte, 0x100e0d), inkStick: tint(base.satin, 0x111013), sealPaste: tint(base.matte, 0x8e1912),
    sealStone: tint(base.gloss, 0xbf8a4c), sealStone2: tint(base.gloss, 0x7d5a46), zisha: tint(base.satin, 0x6a3523),
    oil: tint(base.wet, 0x2a1a06), waxPool: tint(base.wet, 0x8a2416), wick: tint(base.matte, 0x1e1a15), ash: tint(base.matte, 0x6c6862), incense: tint(base.matte, 0x553624),
    twig: tint(base.matte, 0x4b3b2b), flower: tint(base.satin, 0xe89a2a), flowerOld: tint(base.matte, 0x9a5a26),
    mirror: tint(base.metal, 0xb8a070), rock: tint(base.satin, 0x4a4947), hornComb: tint(base.gloss, 0x5b3b22),
    qinString: tint(base.satin, 0xd8c9a0), tassel: tint(base.matte, 0x6f7f9a), tasselRed: tint(base.matte, 0x8c2219),
    cord: tint(base.matte, 0x6e2d21), cordRed: tint(base.matte, 0x9e2618), shoeCloth: tint(base.matte, 0x253049),
    soleWhite: tint(base.matte, 0xd8cfbd), shoeTrim: tint(base.matte, 0x15161a), felt: tint(base.matte, 0x5e5a55),
    scrollEdge: tint(base.satin, 0x5a4b38), sash: tint(base.clothDS, 0x2c3448), nail: tint(base.satin, 0x26221f), soilTint: tint(base.matte, 0x2e261d), twigGreen: tint(base.satin, 0x4c5a32), orchidFlower: tint(base.satin, 0xd9d6a8), gilt: tint(base.metal, 0xb8913e), lanternFrame: tint(base.matte, 0x2a1d17), matBinding: tint(base.matte, 0x2a2f3a), robeTrim: tint(base.clothDS, 0x1d2230), robeCollar: tint(base.clothDS, 0xe6e1d4),
    leaf: tint(base.clothDS, 0x1b3214), paperSheet: tint(base.matte, 0xe4dcc8), paperSheet2: tint(base.matte, 0xd9cfb6),
    pearl: tint(base.gloss, 0xe8e2d4), silverPin: tint(base.metal, 0xb4b0a6), goldPin: tint(base.metal, 0xc49a4a), rouge: tint(base.matte, 0xa8343a), powder: tint(base.matte, 0xefe8e0),
    bambooSlat: tint(base.satin, 0xc8a868), waterInk: tint(base.wet, 0x262a28), gauzeHem: tint(base.clothDS, 0xc6bda6),
  });
  W.proxy = base.matte;
  // lantern silk: painted panel that glows through its own painting (emissive map), one per lantern
  await Y();
  { const t = T.lanternSilk(); const mk = (n) => up(ds(std({ name: n, map: t, emissiveMap: t, emissive: new THREE.Color(0xffb46c), emissiveIntensity: 0, roughness: 0.75 })), { detail: sheetDet, sss: SHEET(0.12, 0xffd8a8) }); W.lanternSilkA = mk('ir_lanternSilkA'); W.lanternSilkB = mk('ir_lanternSilkB'); }
  await Y();
  W.mirrorFace = std({ name: 'ir_mirrorFace', map: T.mirrorFace(), metalness: 0.3, roughness: 0.3 });
  W.flame = (color) => std({ name: 'ir_flame', color: 0x000000, emissive: new THREE.Color(color), emissiveIntensity: 0, roughness: 1 });
  return { W, A: { R: atlas.R, qin, practice: A0.practice } };
}

function fontReport() {
  try {
    const c = document.createElement('canvas').getContext('2d'); const t = 'abcdefghijklmnopqrstuvwxyz0123456789';
    const w = (f) => { c.font = `40px ${f}`; return c.measureText(t).width.toFixed(1); };
    const base = w('monospace');
    return ['STXingkai', 'STKaiti', 'KaiTi', 'LiSu', 'STLiti', 'FZShuTi', '华文行楷', '楷体'].map((f) => `${f}:${w(`"${f}",monospace`) !== base ? 'Y' : 'n'}`).join(' ');
  } catch (e) { return 'n/a'; }
}

export async function build(ctx, root) {
  if (ctx.params.has('irfonts')) console.log('[interior_rooms] fonts', fontReport());
  const { layout } = ctx;
  const H = layout.HALL;
  const t0 = performance.now();
  const space = new THREE.Group(); space.name = 'interior_rooms_space';
  space.position.set(H.center[0], H.floorY, H.center[1]);
  root.add(space);
  const { W, A } = await makeMaterials(ctx);
  const tTex = performance.now();

  const myBoxes = [];
  const col = (x0, z0, x1, z1, h = 0.9) => (myBoxes.push([Math.min(x0, x1), Math.max(x0, x1), Math.min(z0, z1), Math.max(z0, z1)]), ctx.collision.addBox(
    [H.center[0] + Math.min(x0, x1), H.floorY, H.center[1] + Math.min(z0, z1)],
    [H.center[0] + Math.max(x0, x1), H.floorY + Math.max(h, 0.62), H.center[1] + Math.max(z0, z1)]));
  const _rd = ctx.quality?.roomDetail || 'full';
  const B = new Batch('interior_rooms'); B.proxyMaterial = _rd === 'full' ? W.proxy : null;
  if (!ctx.params.has('irnowarp') && _rd === 'full') B.warp = makeWarp(17, +(ctx.params.get('irwarp') || 1.5));
  const skipList = (ctx.params.get('irskip') || '').split(',');
  const R = { B, W, A, col, softBox, skip: (n) => skipList.includes(n), at: (x, y, z, ry = 0) => B.sub(M(x, y, z, 0, ry, 0)) };
  const Y = ctx.yield ? () => ctx.yield() : () => Promise.resolve();
  await Y();
  R.yield = Y;
  if (ctx.params.has('irgin')) R.ginEnd = +ctx.params.get('irgin');   // r5 debug: bed gauze end-panel inset (m)
  B.proxyTag = 'study'; const study = await buildStudy(R);
  await Y();
  B.proxyTag = 'bedroom'; const bed = await buildBedroom(R);
  await Y();
  if (ctx.params.has('irdbgavg')) W.hhl.userData.irU.uIrAlb.value.w = +ctx.params.get('irdbgavg') || -1;
  if (ctx.params.has('irknot')) W.hhl.userData.irU.uIrKnot.value.x = +ctx.params.get('irknot');   // r5 debug: 鬼脸 density (0 = off)
  if (study.deskZone) { const z = study.deskZone; setWear(W.hhl, { zone: [H.center[0] + z[0], H.floorY + z[1], H.center[1] + z[2], z[3], z[4]] }); }
  // r3b: ring stains: cup / washer marks on the desk (darker), pale water blooms in the wax of the 紫檀 炕桌
  const ringsW = (y, list) => ({ y: H.floorY + y, list: list.map(([x, z, r, a]) => [H.center[0] + x, H.center[1] + z, r, a]) });
  if (study.rings) for (const [mat, rr] of [[W.hhl, study.rings.desk], [W.zitan, study.rings.kang]]) if (rr) setWear(mat, { rings: ringsW(rr.y, rr.list) });
  const gRooms = new THREE.Group(); gRooms.name = 'rooms'; space.add(gRooms);
  if (_rd !== 'full') B.proxies = {};
  const meshes = await B.build(gRooms, Y);
  if (_rd !== 'full') { for (const m of meshes) { ctx.tag(m, { noCastShadow: true, noPointShadow: true, noReflect: true }); } }
  else if (ctx.quality?.pondReflLean) { for (const m of meshes) { ctx.tag(m, { noReflect: true }); } }
  const intLod = ctx.quality?.interiorLodDist || (_rd !== 'full' ? 16 : 0);
  if (intLod > 0) {
    let roomVis = true;
    ctx.onUpdate(() => {
      if (ctx.registry.hjGlowDone === false) return;
      const p = ctx.camera.position;
      const d = Math.hypot(p.x - H.center[0], p.y - (H.floorY + 1.8), p.z - H.center[1]);
      const lim = Math.max(12.5, intLod * (ctx.lodScale || 1));
      if (roomVis && d > lim + 0.75) { roomVis = false; space.visible = false; }
      else if (!roomVis && d < lim - 0.75) { roomVis = true; space.visible = true; }
    });
  }
  const hide = ctx.params.get('irhide');   // debug: comma list of material-name substrings to hide
  if (hide) for (const m of meshes) if (hide.split(',').some((h) => m.name.includes(h))) m.visible = false;

  // ---------------------------------------------------------------- lights, flames, smoke
  const world = (v) => new THREE.Vector3(H.center[0] + v.x, H.floorY + v.y, H.center[1] + v.z);
  const flames = []; const fr = ctx.rand(7);
  // round 3 FX duties: flames are transient (TAA layer); lantern silk shells are the lamp housings (volumetric
  // occlusion / photo mode exclude them), lamp shells for gi / photo mode, explicit prepass so contact shadows and
  // the volumetric haze stop at the shell; metals flagged for gi / ssr / photo mode.
  const shellPrepass = new THREE.MeshNormalMaterial(); shellPrepass.opacity = 0.25;
  const shellOf = (mat) => meshes.filter((m) => m.material === mat).map((m) => { m.userData.lampShell = true; m.userData.prepassMaterial = shellPrepass; return m; });
  for (const m of [W.lanternSilkA, W.lanternSilkB]) m.userData.translucency = 0.55;
  for (const m of [W.silk, W.silkHeavy]) m.userData.translucency = 0.6;
  // r5 (audit detail#2 / arch#17): the black streaks on the rear gauze came from fx gi alone (A/B: ssr / contact /
  // temporal / volumetric do not make them): gi matches every fragment to the prepass surface within a depth tolerance,
  // and the blended gauze (not in the prepass) took the crevice GTAO of the 围子 / corner posts its folds came close to.
  // Fixed in the geometry (bedroom.js: panels 11 cm clear of the 围子). Putting the gauze INTO the prepass also removed
  // them, but then the 围子 seen through the gauze lost its match and fell back to gi's probe-volume path, which is black
  // next to the pocketed probe above the folded quilt: off by default, ?irgauzepre=1 to A/B. Gauze is static: TAA layer
  // explicitly off.
  for (const m of meshes) if (m.material === W.silk || m.material === W.silkHeavy) m.userData.taaLayer = false;
  if (ctx.params.get('irgauzepre') === '1') {
    const gpre = new THREE.MeshNormalMaterial({ side: THREE.DoubleSide }); gpre.blending = THREE.NoBlending; gpre.opacity = 0.1; gpre.userData.smoothness = 0.1;
    for (const m of meshes) if (m.material === W.silk || m.material === W.silkHeavy) m.userData.prepassMaterial = gpre;
  }
  for (const m of [W.bronze, W.brass, W.mirror?.base, W.gilt?.base]) if (m) m.userData.metal = true;
  const addFlame = (relPos, o) => {
    const f = makeFlame(W.flame, o.color);
    f.mesh.userData.taaLayer = true; f.mesh.children.forEach((c) => { c.userData.taaLayer = true; });
    f.mesh.position.copy(relPos); space.add(f.mesh);
    ctx.lights.addEmissive(f.mat, { intensity: o.flameI ?? 9, flicker: 0.5 });
    ctx.lights.addEmissive(f.coreMat, { intensity: (o.flameI ?? 9) * 1.4, flicker: 0.5 });
    flames.push({ f, seed: fr() * 10 });
  };
  // Lamps are interior (weather skips them for outdoor rain), reach 4-5 m only (so they never light the roof
  // outside), and the two shadowed ones use the engine's static cube shadows (soft: wide PCF disc).
  const lamp = (o) => {
    const L = ctx.lights.addLamp({ interior: true, decay: 2, ...o });
    if (L && o.castShadow) { L.shadow.radius = o.radius ?? 6; L.shadow.bias = -0.0008; L.shadow.normalBias = 0.012; }
    return L;
  };
  const shadows = !ctx.params.has('irnoshadow');
  // 1. desk oil lamp (shadowed)
  addFlame(study.lampPos, { flameI: 5 });
  lamp({ name: 'study_oil_lamp', kind: 'oil', sourceRadius: 0.015, position: world(study.lampPos.clone().add(new THREE.Vector3(0, 0.035, 0))), color: 0xffaa5c, intensity: 1.15, distance: 4.5, castShadow: shadows, priority: 8, flicker: 0.45, shadowMapSize: 2048, radius: 7 });
  // 2. standing silk lantern by the rear window
  ctx.lights.addEmissive(W.lanternSilkA, { color: 0xffb46c, intensity: 1.2, flicker: 0.12 });
  lamp({ name: 'study_lantern', kind: 'lantern', sourceRadius: 0.11, housing: shellOf(W.lanternSilkA), position: world(study.standLampPos.clone().add(new THREE.Vector3(0, 0.05, 0))), color: 0xffb670, intensity: 2.4, distance: 4.6, flicker: 0.12, castShadow: shadows, priority: 3, shadowMapSize: 1024, radius: 5 });   // last free slot: keeps its light inside the walls
  // 3. bedside candle (shadowed)
  addFlame(bed.candlePos, { flameI: 5 });
  const candleL = lamp({ name: 'bedroom_candle', kind: 'candle', sourceRadius: 0.01, position: world(bed.candlePos.clone().add(new THREE.Vector3(0, 0.03, 0))), color: 0xffa858, intensity: 1.5, distance: 4.8, castShadow: shadows, priority: 6, flicker: 0.5, shadowMapSize: 2048, radius: 11 });
  // 4. small table lantern on the dressing table
  ctx.lights.addEmissive(W.lanternSilkB, { color: 0xffb46c, intensity: 0.4, flicker: 0.12 });
  lamp({ name: 'bedroom_lantern', kind: 'lantern', sourceRadius: 0.075, housing: shellOf(W.lanternSilkB), position: world(bed.tableLampPos.clone().add(new THREE.Vector3(0.0, 0.0, 0))), color: 0xffb670, intensity: 0.4, distance: 3.2, flicker: 0.12 });

  const smoke = makeSmoke(ctx, 0.5);
  smoke.position.copy(study.smokePos); smoke.userData.taaLayer = true; space.add(smoke);

  // the candle's wax glows from inside near its flame (subsurface light), following the lamp's own ignition/flicker
  const glow = W.candleRed.userData.irU.uIrGlow.value;
  glow.set(H.floorY + bed.candlePos.y - 0.024, 0.026, 0, 0);
  ctx.onUpdate((dt, t, env) => {
    if (candleL) glow.z = 1.4 * candleL.intensity / (candleL.userData.lampRecord?.base || 1.5);
    const on = env.lamps;
    for (const F of flames) {
      const vis = on > 0.02;
      F.f.mesh.visible = vis;
      if (!vis) continue;
      const k = Math.min(1, on * 1.4);
      const fl = 1 + 0.07 * Math.sin(t * 13.1 + F.seed) * Math.sin(t * 7.3 + F.seed * 2.1);
      F.f.mesh.scale.set(k * (1 - 0.03 * (fl - 1)), k * fl, k);
      F.f.mesh.rotation.z = 0.05 * Math.sin(t * 1.7 + F.seed) + 0.03 * Math.sin(t * 4.3 + F.seed);
    }
  });

  // debug (?irdbg): per-material wear uniforms as the renderer holds them
  if (ctx.params.has('irdbg')) {
    let n = 0;
    ctx.onUpdate(() => {
      if (++n !== 40) return;
      const out = [];
      ctx.scene.traverse((o) => {
        if (!o.isMesh || !/ir_(hhl|bronze|candle|brass)/.test(o.material.name)) return;
        const pr = ctx.renderer.properties.get(o.material); const u = pr.uniforms;
        out.push(`${o.material.name}${o.material.userData.isInteriorVariant ? '(int)' : ''} prog=${pr.currentProgram?.id} pat=${u?.uIrPat ? u.uIrPat.value.toArray().map((v) => v.toFixed(2)) : 'none'} same=${u?.uIrPat === o.material.userData.irU?.uIrPat}`);
      });
      console.log('[interior_rooms] dbg ' + out.join(' | '));
    });
  }
  // debug (?irprog): which shader program each material in the scene ended up on
  if (ctx.params.has('irprog')) {
    let n = 0;
    ctx.onUpdate(() => {
      if (++n !== 40) return;
      const by = new Map();
      ctx.scene.traverse((o) => {
        if (!o.isMesh) return;
        for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
          const pr = ctx.renderer.properties.get(m).currentProgram; if (!pr) continue;
          const k = pr.id + ':' + pr.name; if (!by.has(k)) by.set(k, new Set()); by.get(k).add((m.name || m.type) + (o.userData.irProxy ? '(proxy)' : ''));
        }
      });
      const ks = ctx.renderer.info.programs.filter((pr) => /ir_cane|ir_miscMatte|ir_inkstone/.test(pr.name)).map((pr) => pr.id + ':' + pr.name + ' => ' + pr.cacheKey);
      if (ks.length) console.log('[interior_rooms] progkeys ' + ks.join(' ##### '));
      console.log('[interior_rooms] programs ' + ctx.renderer.info.programs.length + ' :: ' + [...by].map(([k, v]) => `${k}=[${[...v].slice(0, 6).join(',')}${v.size > 6 ? ',+' + (v.size - 6) : ''}]`).join(' | '));
    });
  }

  // debug (?irunits): texture units per drawn program (scene-wide), to find who exceeds the 16-unit limit
  if (ctx.params.has('irunits')) {
    let n = 0;
    ctx.onUpdate(() => {
      if (++n !== 12) return;
      const gl = ctx.renderer.getContext(); const S = new Set([gl.SAMPLER_2D, gl.SAMPLER_CUBE, gl.SAMPLER_3D, gl.SAMPLER_2D_SHADOW, gl.SAMPLER_2D_ARRAY, gl.SAMPLER_2D_ARRAY_SHADOW, gl.SAMPLER_CUBE_SHADOW, gl.INT_SAMPLER_2D, gl.UNSIGNED_INT_SAMPLER_2D]);
      const out = new Map();
      ctx.scene.traverse((o) => {
        if (!o.isMesh) return;
        for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
          const pr = ctx.renderer.properties.get(m).currentProgram; if (!pr) continue;
          let u = 0; const names = [];
          for (let i = 0, c = gl.getProgramParameter(pr.program, gl.ACTIVE_UNIFORMS); i < c; i++) { const a = gl.getActiveUniform(pr.program, i); if (a && S.has(a.type)) { u += a.size; names.push(a.name.replace('[0]', '') + (a.size > 1 ? 'x' + a.size : '')); } }
          if (u >= 14) out.set(pr.id, `${m.name || m.type}@${o.name}: ${u} [${names.join(',')}]`);
        }
      });
      console.error('[interior_rooms] units>=14 (debug, ?irunits only): ' + [...out.values()].join(' || '));
    });
  }

  // ---------------------------------------------------------------- tags
  ctx.markInterior(space);
  if (ctx.params.get('irshell') === '1') buildDebugShell(ctx, root);

  // verify nothing of ours intrudes into the hall's walk lanes (keepClear, hall-relative rects)
  const intr = [];
  for (const b of myBoxes) for (const k of H.keepClear) {
    const ox = Math.min(b[1], k[1]) - Math.max(b[0], k[0]), oz = Math.min(b[3], k[3]) - Math.max(b[2], k[2]);
    if (ox > 0.005 && oz > 0.005) intr.push(`box[${b.map((v) => v.toFixed(2))}] x lane[${k}]`);
  }
  if (ctx.params.has('irstats')) console.log('[interior_rooms] tris by mesh: ' + meshes.map((m) => [m.name.split(':').slice(1).join(':'), Math.round(m.geometry.index.count / 3)]).sort((a, b) => b[1] - a[1]).map(([n, t]) => `${n}=${t}`).join(' '));
  if (intr.length) console.warn('[interior_rooms] keepClear intrusions:', intr.join('; '));
  const tris = B.tris;
  ctx.registry.interiorRooms = { tris, texMs: Math.round(tTex - t0), ms: Math.round(performance.now() - t0) };
  console.log(`[interior_rooms] built: ${meshes.length} meshes, ${Math.round(tris / 1000)}k tris (+${Math.round((B.shadowTris || 0) / 1000)}k shadow proxy), textures ${Math.round(tTex - t0)} ms, total ${Math.round(performance.now() - t0)} ms`);
}
