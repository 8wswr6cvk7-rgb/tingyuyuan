// Hall (堂屋) furniture, lighting, painting, plaque, porch lanterns
// A Ming scholar-official's reception hall in the 明间 of 聽雨堂: 紫檀 翘头案 against the 屏门 with a 大理石插屏,
// a 青花 vase holding a 桂花 spray, brass candlesticks and a 灵璧石; 中堂 ink landscape + 楹聯 + 「聽雨堂」 plaque
// (all TRADITIONAL characters, brush-written); 黄花梨 八仙桌 + 四出头官帽椅; side rows of 榉木 圈椅 / 茶几 with tea,
// a handscroll, a 盆景 and a brass-mounted 官皮箱; 紫檀 香几 with the 炉瓶三事 (censer, box, tool vase) and smoke;
// 花几 with an orchid; two 宫灯 and two porch 纱灯.
//
// Shader programs: everything here except the incense smoke uses ONE material configuration (a clone of the
// library's furniture-wood material with all six map slots bound, plus a small per-vertex wear patch), so the
// whole module costs ~2 programs (+ the smoke) instead of ~15 — see makeMaterials().
import * as THREE from 'three';
import { Builder, M, V3, cbox, rod, lathe, prep, shadeAway } from './interior_hall/geom.js';
import * as F from './interior_hall/furniture.js';
import * as O from './interior_hall/objects.js';
import * as A from './interior_hall/art.js';
import * as FX from './interior_hall/fx.js';
import * as LT from './interior_hall/lanterns.js';
import { noise, smoothstep } from '../core/util.js';

export const meta = { name: 'interior_hall', label: '堂屋陈设', order: 40 };

// Hall-local placement (xr east+, yr above finished floor, zr south+)
const SCREEN_FACE = -2.7825;          // front face of the 屏门 panels (hall_joinery: z -2.8175..-2.7825)
const AN_Z = -2.50;                    // 翘头案 centre (back edge 5 cm off the screen)
const TABLE_Z = -1.78;                // 八仙桌 centre (pushed against the 案)
const SIDE_X = 1.78;                  // side seating rows
const LAMP_COLOR = 0xffc690;          // lantern light through silk: warm but not sodium-orange
const CANDLE_COLOR = 0xffb072;

export async function build(ctx, root) {
  const { layout } = ctx;
  const HALL = layout.HALL;
  const [hx, hz] = HALL.center, fy = HALL.floorY;
  const R = ctx.rand(9071);
  const n3 = (x, y, z) => noise.noise3(x, y, z);

  const hall = new THREE.Group(); hall.name = 'interior_hall.room';
  hall.position.set(hx, fy, hz); root.add(hall);
  const porch = new THREE.Group(); porch.name = 'interior_hall.porch';
  porch.position.set(hx, fy, hz); root.add(porch);
  const W = (xr, yr, zr) => [hx + xr, fy + yr, hz + zr];

  const T0 = performance.now(), tl = [], tlog = (l) => { if (ctx.params.get('ihprof')) tl.push(l + ':' + Math.round(performance.now() - T0)); };
  // r5 (CONTRACT 11.9): the build used to run as ONE 2.3-5.7 s main-thread task (part of the share package's
  // '页面无响应' on a cold first visit). tick() hands the thread back to the browser whenever ~40 ms of work have
  // passed since the last yield; heavy canvases (scroll painting, couplets, brocade, 青花) yield inside too.
  const Yd = ctx.yield ? () => ctx.yield() : () => new Promise((r) => setTimeout(r, 0));
  let tY = performance.now();
  const gaps = [];
  const tick = async (label) => {
    if (label) tlog(label);
    const gap = performance.now() - tY;
    if (gap > 40) { gaps.push([Math.round(gap), label || '-']); await Yd(); tY = performance.now(); }
  };
  const rocksP = O.prebuildTaihu();          // r5: the two SDF rocks generate on workers meanwhile
  await Yd(); tY = performance.now();
  const fontsReady = A.ensureFonts();     // system CJK fonts load while the geometry is built
  const K = await makeMaterials(ctx, tick);
  // r3b library wear paths (world XZ, up-facing faces only, k < 0 = dust): the places a duster skips. Our own
  // per-vertex wear (aWear) already carries polish / grime / scuffs; these add patchy per-pixel dust films.
  const WP = (x0, z0, x1, z1, w, k, y0, y1) => ({ a: [hx + x0, hz + z0], b: [hx + x1, hz + z1], w, k, y: [fy + y0, fy + y1] });
  K.zitan.userData.wearPaths = [
    WP(-2.1, -2.49, 2.1, -2.49, 0.3, -0.7, -0.01, 0.14),                      // 托子 runners, 香几 / 花几 托泥, low stretchers
    WP(-1.87, -2.53, -1.73, -2.47, 0.17, -0.35, 0.93, 0.97),                  // 香几 top: a film of ash round the censer
  ];
  K.hhl.userData.wearPaths = [
    WP(-1.2, TABLE_Z + 0.03, 1.2, TABLE_Z + 0.03, 0.4, -1.8, 0.12, 0.27),    // 官帽椅 side / rear stretchers
    WP(-SIDE_X + 0.01, -1.32, -SIDE_X + 0.01, -0.98, 0.16, -0.9, 0.15, 0.5),  // 官皮箱 lid on the low shelf
  ];
  K.jumu.userData.wearPaths = [
    WP(-SIDE_X, -2.1, -SIDE_X, -0.2, 0.34, -1.1, 0.1, 0.27),                  // tea-table shelves + 圈椅 stretchers
    WP(SIDE_X, -2.1, SIDE_X, -0.2, 0.34, -1.1, 0.1, 0.27),
  ];
  tlog('materials');

  // ================================================================ furniture
  // material-key consolidation (fewer draw calls): small things share a related material
  const b = new Builder({
    wick: 'dark', iron: 'dark', stick: 'zisha', soil: 'moss', foliage: 'leaf', leafO: 'leaf',
    jade: 'ivory', gilt: 'brass', frame: 'lframe', cord: 'tassel', tie: 'tassel',
  }, ['zitan', 'hhl', 'jumu', 'lframe'], {
    tint: 0.08,                       // r5: boards / members vary a little more in tone (detail#18 'varied by board')
    // 黄花梨: figure stretched 3.3x along the grain and compressed 1.6x across it -> fine, near-straight lines
    uvScale: { hhl: [0.3, 1.6] },
    // turned-profile concavity -> [valley wear, ridge wear] ([albedo, warmth, rough]): dust / tarnish in the
    // necks and coves, ridges rubbed bright (metals), glaze pooling darker in the valleys (ceramics)
    cav: {
      brass: [[-0.6, 0.6, 0.5], [0.18, -0.2, -0.35]], bronze: [[-0.5, 0.3, 0.4], [0.3, -0.1, -0.3]], pewter: [[-0.4, 0, 0.3], [0.15, 0, -0.2]],
      zitan: [[-0.35, -0.3, 0.3], [0.08, -0.1, -0.2]], hhl: [[-0.35, -0.3, 0.3], [0.08, -0.1, -0.2]], jumu: [[-0.35, -0.3, 0.3], [0.08, -0.1, -0.2]],
      bw: [[-0.1, 0, 0], [0.03, 0, 0]], bw2: [[-0.1, 0, 0], [0.03, 0, 0]], celadon: [[-0.15, 0, 0], [0.05, 0, 0]],
    },
  });
  const boxes = [];
  const tone = () => (R() - 0.5) * 0.1;          // each piece aged a little differently
  const place = (fn, key, x, z, ry = 0, o = {}) => {
    const base = M(x, 0, z, ry);
    const ext = fn(b, key, base, { tone: tone(), ...o });
    if (ext) boxes.push(worldBox(ext, x, z, ry));
    return base;
  };
  // r3b de-perfection: a hall in use — the host's chairs are not squared to the table (the guest's pulled out and
  // turned toward the door, the host's nudged), the side rows drift a few cm / degrees, nothing sits on a grid.
  // A separate PRNG keeps the r3a random sequence (candles, books, leaves) unchanged.
  const RJ = ctx.rand(5151), jit = (a) => (RJ() - 0.5) * 2 * a;
  place(F.qiaotouAn, 'zitan', 0.004, AN_Z, 0.0025);
  place(F.baxianTable, 'hhl', -0.006, TABLE_Z + 0.004, -0.006);
  const chairPose = [
    [-0.835 - 0.014, TABLE_Z + 0.055, 0.075],      // west (guest): pulled out ~4 cm, turned ~4 deg toward the hall
    [0.835 + 0.006, TABLE_Z + 0.016, -0.028],      // east (host): nudged
  ];
  const chairM = chairPose.map(([x, z, ry]) => { place(F.guanmaoyi, 'hhl', x, z, ry); return M(x, 0, z, ry); });
  const sideM = {};
  for (const sx of [-1, 1]) {
    const ry = sx < 0 ? Math.PI / 2 : -Math.PI / 2;
    for (const zc of [-1.75, -0.55]) {
      const x = sx * SIDE_X + jit(0.014), z = zc + jit(0.018), r = ry + jit(0.045);
      place(F.quanyi, 'jumu', x, z, r, { brassKey: 'brassFoot' });
      sideM[sx + ':' + zc] = M(x, 0, z, r);
    }
    place(F.teaTable, 'jumu', sx * SIDE_X + jit(0.006), -1.15 + jit(0.006), ry + jit(0.014));
  }
  place(F.xiangJi, 'zitan', -1.80, -2.47, 0.06);
  place(F.huaJi, 'zitan', 1.80, -2.47, -0.035);
  await tick('f:tables');
  // brocade seat cushions: the host's pair, and — unevenly, as a hall is actually used — two of the guest chairs;
  // each follows its chair, a little crooked on the seat
  const cushionKeys = { cover: 'brocade', pipe: 'piping' };
  const RC = ctx.rand(6262), uvOff = () => [RC() * 0.16, RC() * 0.16];   // r5: each cover cut from a different part of the bolt
  chairM.forEach((cm, i) => F.cushion(b, cushionKeys, cm.clone().multiply(M(i ? 0.004 : -0.009, 0.5 + 0.021, 0.01 + (i ? 0 : 0.012), (R() - 0.5) * 0.06 + (i ? 0.02 : -0.05))), 0.47, 0.38, 0.042, { tone: tone(), uvOff: uvOff() }));
  F.cushion(b, cushionKeys, sideM['-1:-0.55'].clone().multiply(M(0.006, 0.495 + 0.021, 0.015, 0.05)), 0.48, 0.39, 0.042, { tone: tone(), uvOff: uvOff() });
  F.cushion(b, cushionKeys, sideM['1:-1.75'].clone().multiply(M(-0.004, 0.495 + 0.021, 0.01, -0.04)), 0.48, 0.39, 0.042, { tone: tone(), dent: 0.004, uvOff: uvOff() });

  await tick('furniture');
  // ================================================================ objects
  const anTop = 0.90;
  O.vase(b, { bw: 'bw', wood: 'zitan', leaf: 'leafO', flower: 'osmFl', bark: 'bark' }, M(0.97, anTop, AN_Z + 0.01, 0.3), R);
  await tick('o:vase');
  O.tableScreen(b, { wood: 'zitan', marble: 'marble' }, M(-0.97, anTop, AN_Z - 0.03, 0));
  const flameTips = [];
  for (const sx of [-1, 1]) {
    const x = sx * 0.53 + (sx < 0 ? -0.008 : 0.005), z = AN_Z + 0.02 + (sx < 0 ? 0.011 : -0.006);   // r3b: set down by hand, not on a grid
    const tip = O.candlestick(b, { brass: 'bronze', candle: 'candle', candleTop: 'candleTop', wick: 'wick' }, M(x, anTop, z, R() * 6), R);   // Ming altar sticks: bronze
    flameTips.push(V3(x, anTop + tip, z));
  }
  await tick('o:candles');
  const rocks = await rocksP; tY = performance.now();   // (waiting on the workers is not main-thread work)
  O.scholarRock(b, { stone: 'stone', wood: 'zitan' }, M(0, anTop, AN_Z + 0.02, 0.2), n3, rocks?.rock);
  await tick('o:rock');
  // 香几: 炉瓶三事 — censer, incense box, tool vase
  const xjTop = 0.95, CENSER = [-1.80, -2.51];
  const stickTip = O.censer(b, { bronze: 'bronze', wood: 'zitan', ash: 'ash', stick: 'stick' }, M(CENSER[0], xjTop, CENSER[1], 0.4));
  O.incenseBox(b, 'tihong', M(-1.80 + 0.10, xjTop, -2.40, 0.7));
  O.toolVase(b, { bronze: 'bronze', brass: 'brass' }, M(-1.80 - 0.105, xjTop, -2.405, 0.6));
  await tick('o:censer');
  // 花几: orchid
  O.orchid(b, { pot: 'celadon', wood: 'zitan', soil: 'soil', leaf: 'leaf', flower: 'flower' }, M(1.80, 1.02, -2.47, 0.5), R);
  await tick('o:orchid');
  // west tea table: 盆景 on top, a brass-mounted 官皮箱 on the shelf
  O.penjing(b, { basin: 'celadon', stone: 'taihu', bark: 'bark', foliage: 'foliage', moss: 'moss' }, M(-SIDE_X, 0.70, -1.15, Math.PI / 2 + 0.15), R, n3, { preStone: rocks?.penjing });
  await tick('o:penjing');
  O.documentBox(b, { wood: 'hhl', brass: 'brass' }, M(-SIDE_X + 0.01, 0.133, -1.15, Math.PI / 2 + 0.04));
  // east tea table: tea things + a handscroll; stitched books on the shelf
  O.teaSet(b, { zisha: 'zisha', white: 'white', tray: 'lacquer', pewter: 'pewter' }, M(SIDE_X + 0.02, 0.70, -1.24, -Math.PI / 2 + 0.3));
  O.handscroll(b, { cover: 'brocade', knob: 'ivory', tie: 'tie' }, M(SIDE_X - 0.08, 0.70, -1.0, -0.18), 0.26, 0.019);
  O.books(b, { cloth: 'cloth', paper: 'paper', thread: 'ivory' }, M(SIDE_X, 0.133, -1.15, -Math.PI / 2 + 0.1), R);
  await tick('o:tea+books');
  // 八仙桌: covered tea bowls for host and guest
  // r3b: the guest has drunk — his lid sits ajar against the rim (to let the leaves settle); the bowls are not
  // mirror images of each other on the table
  for (const sx of [-1, 1]) O.gaiwan(b, 'bw2', M(sx * 0.31 + (sx < 0 ? 0.018 : -0.01), 0.86, TABLE_Z + 0.16 + (sx < 0 ? 0.025 : -0.012), R() * 6), { ajar: sx < 0 });

  // ================================================================ lived-in traces (r3b)
  // fallen 桂花 florets: the spray sheds its tiny four-petalled flowers onto the 案 around the vase (more on the
  // side and front the spray leans over), a few already browned, and a handful on the floor in front of the 案
  O.fallenFlorets(b, 'osmFl', M(0.97, anTop, AN_Z + 0.01, 0), RJ, {
    n: 46, centre: [-0.06, 0.05], spread: [0.17, 0.09], rMin: 0.075, zMin: -0.205, zMax: 0.205,
    floor: { n: 9, y: -anTop, centre: [-0.1, 0.33], spread: [0.16, 0.08] },
  });
  await tick('o:florets');
  // incense ash: grey flakes and a couple of fallen ash curls on the 香几 top around the censer (not on the box /
  // tool vase), plus wax: a drip that reached each candlestick pan
  O.ashSpill(b, 'ash', M(CENSER[0], xjTop, CENSER[1], 0), RJ, { avoid: [[0.10, 0.11, 0.05], [-0.105, 0.105, 0.045]], rMin: 0.082, rMax: 0.175 });
  // r5 (detail#20): the 案 top carries only a fine dust film (shader), wiped clean where things stand; the west
  // candlestick and the rock were set back a little off their spots after the last dusting (clean crescents)
  {
    const C = K.zitan.userData.ihU.uIhClean.value;
    C[0].set(-0.538 - 0.012, AN_Z + 0.031 + 0.007, 0.078, 0.078);     // west candlestick (moved)
    C[1].set(0.535, AN_Z + 0.014, 0.077, 0.077);                      // east candlestick
    C[2].set(0.008, AN_Z + 0.02 - 0.006, 0.118, 0.079);               // rock stand (moved)
    C[3].set(0.97, AN_Z + 0.01, 0.075, 0.075);                        // vase stand
    C[4].set(-0.97 - 0.13, AN_Z - 0.03, 0.022, 0.08);                 // table screen feet
    C[5].set(-0.97 + 0.13, AN_Z - 0.03, 0.022, 0.08);
  }

  tlog('objects');
  // ================================================================ wall art (中堂, 楹聯, 匾額) — traditional characters, brush-written
  if (fontsReady) await fontsReady;   // system fonts are usually ready: then no yield (keeps the build contiguous)
  tlog('fonts');
  A.PROF.on = !!ctx.params.get('ihprof');
  const scroll = await A.makeScroll(ctx.rand(31337), tick); await tick('scroll');
  K.painting = K.U(null, { map: scroll.map, normalMap: scroll.normal, normalScale: [0.5, 0.5], roughness: 0.86 }, undefined, K.R3.sheet);
  const sTop = 2.95, [sw, sh] = scroll.size;
  hall.add(hangingScroll(K.painting, sw, sh, V3(0, sTop - sh / 2, SCREEN_FACE + 0.006), R));
  rodsFor(b, sw, sTop, sTop - sh, 0, SCREEN_FACE + 0.006, 0.017, 'ivory');
  const couplets = [
    { x: 0.985, text: '一簾疏雨添詩意', side: 'right', small: '聽雨堂主人雅正' },    // 上聯 on the right (east)
    { x: -0.985, text: '半榻清風伴墨香', side: 'left', small: '松泉居士書' },       // 下聯 on the left
  ];
  for (const c of couplets) {
    const t = await A.makeCouplet(ctx.rand(c.x > 0 ? 77 : 78), c.text, c.side, c.small, tick);
    const m = K.U(null, { map: t.map, roughnessMap: t.mr, metalnessMap: t.mr, normalMap: t.normal, normalScale: [0.35, 0.35], roughness: 1, metalness: 1 }, undefined, K.R3.sheet);
    await tick('cpl:mat');
    const top = 2.90 - (c.x > 0 ? 0 : 0.009), [cw, ch] = t.size;      // r3b: hung by hand, the left one 9 mm lower
    hall.add(hangingScroll(m, cw, ch, V3(c.x, top - ch / 2, SCREEN_FACE + 0.006), R, 0.5, c.x > 0 ? 0.6 : -0.8));
    rodsFor(b, cw, top, top - ch, c.x, SCREEN_FACE + 0.006, 0.011, 'zitan');
    await tick('couplet');
  }
  tlog('couplets');
  const plaque = A.makePlaque(ctx.rand(4242)); await tick('plaque');
  hall.add(buildPlaque(K, plaque, b));
  // r3b: an old cobweb high in the rear-east corner of the 明间 (屏门 top / step column / tie beam).
  // r5 (arch#4): REMOVED by default — that corner is on the 屏门 face the guests look at from the side seats (the
  // strands read from the west 圈椅), and a host keeps the 堂屋 swept; the garden keeps at most 2-3 webs, in dark corners
  // nobody faces (pavilions owner). Opt-in for A/B: ?ihweb=1. Also saves its transparent program.
  if (ctx.params.get('ihweb') === '1') hall.add(cobweb(K, ctx.rand(808)));
  if (A.PROF.on) console.log('[interior_hall] art ' + Object.entries(A.PROF.t).map(([k, v]) => k + ':' + Math.round(v)).join(' '));

  // ================================================================ lanterns (palace lanterns hang from the rear 金桁)
  const lanternY = HALL.purlins[4].y - HALL.purlinDiameter / 2 + 0.03;
  const lanternZ = HALL.purlins[4].z;
  let lampLocal = null;
  const tasselScale = ctx.quality?.tasselScale ?? 1;
  for (const sx of [-1, 1]) {
    const L = LT.palaceLantern(lanternY - 2.72 - 0.705, tasselScale);
    const m = M(sx * 1.05, lanternY, lanternZ, sx * 0.12);
    if (!lampLocal) lampLocal = L.lightPos.clone().applyMatrix4(m).setX(0);
    // the shared lantern light stands for the flames INSIDE the lanterns: the silk must not also be lit by it from
    // outside (it would blow out) — bend the silk normals away from it; the silk glows by emission. The frame,
    // skirt and tassels stay lit (in reality by the other lantern).
    for (const [k, arr] of L.builder.parts) for (const g of arr) { g.applyMatrix4(m); prep(g); if (k === 'silkPalace') shadeAway(g, lampLocal); b.add(k, g); }
    L.builder.parts.clear();
  }

  // ================================================================ merge static geometry
  const fixed = new THREE.Group(); fixed.name = 'interior_hall.furniture'; hall.add(fixed);
  // lantern frames/silk/tassels glow or sit next to the light: never cast shadows (no hard spoke shadows)
  const noCast = new Set(['dark', 'tassel', 'silkPalace', 'lframe', 'osmFl', 'flower', 'ash', 'candleTop']);
  const triLog = [];
  let silkPalaceMesh = null;
  for (const key of b.keys()) {
    const g = b.merged(key); if (!g) continue;
    const mesh = new THREE.Mesh(g, K[key] || K.zitan);
    triLog.push(key + ':' + (g.index.count / 3));
    mesh.name = 'ih_' + key;
    if (noCast.has(key)) mesh.userData.noCastShadow = true;
    if (key === 'silkPalace') {
      // r3 (CONTRACT 11.2/11.4): the glowing silk shell stays out of GTAO (noAO) but IS in the depth prepass, so
      // contact shadows / volumetric haze / SSR / DOF see the lantern body; it is the lamp's housing
      mesh.userData.noAO = true; mesh.userData.lampShell = true;
      mesh.userData.prepassMaterial = SHELL_PREPASS();
      silkPalaceMesh = mesh;
    }
    fixed.add(mesh);
    await tick();
  }
  if (ctx.params.get('ihprof')) console.log('[interior_hall] tris ' + triLog.join(' '));
  tlog('merge');

  // ================================================================ flames, ember, smoke
  const flames = [];
  const fgeo = FX.flameGeometry(0.03, 0.0062);
  flameTips.forEach((p, i) => {
    const f = new THREE.Mesh(fgeo, K.flame); f.position.copy(p);
    f.userData.noAO = true; f.userData.noShadow = true; f.userData.noRainOcc = true; f.userData.noReflect = true;
    f.userData.taaLayer = true;            // flickering, moving: transient layer (no TAA smear)
    hall.add(f); flames.push({ mesh: f, ph: i * 17.3 });
  });
  // r3: a soft additive glow card per flame (~4x the flame, camera-facing): the halo a candle flame throws into
  // the eye and the smoky air close to it; fades in and out with the flame. Transparent => out of the prepass.
  const glowMat = new THREE.MeshBasicMaterial({ map: glowTexture(), color: new THREE.Color(1.0, 0.6, 0.28), transparent: true, opacity: 0,
    blending: THREE.AdditiveBlending, depthWrite: false, fog: false });
  glowMat.name = 'ih_candle_glow';
  const glowGeo = new THREE.PlaneGeometry(0.11, 0.15); glowGeo.translate(0, -0.006, 0);
  const glows = flameTips.map((p) => {
    const g = new THREE.Mesh(glowGeo, glowMat); g.position.copy(p).add(V3(0, 0.012, 0));
    g.userData.noAO = true; g.userData.noShadow = true; g.userData.noRainOcc = true; g.userData.noReflect = true; g.userData.taaLayer = true;
    g.renderOrder = 2; g.frustumCulled = false;
    g.onBeforeRender = (r, sc, cam) => { cam.getWorldQuaternion(g.quaternion); };
    hall.add(g); return g;
  });
  const ember = new THREE.Mesh(new THREE.SphereGeometry(0.0016, 8, 6), K.ember);
  ember.position.set(CENSER[0] + 0.004, xjTop + stickTip - 0.001, CENSER[1] + 0.002);
  ember.userData.noShadow = true; ember.userData.noAO = true;
  hall.add(ember);
  const smoke = FX.makeSmoke(ctx, 0.95, 7, 140);     // r5: 3 filaments + 4 wisps (art#17 / arch#13)
  smoke.position.copy(ember.position); smoke.userData.noAO = true; smoke.userData.noShadow = true; smoke.userData.noRainOcc = true; smoke.userData.noReflect = true;
  smoke.userData.taaLayer = true; ember.userData.taaLayer = true;
  hall.add(smoke);

  // ================================================================ lights
  hall.updateMatrixWorld(true);
  // One shadowed light stands for both 宫灯 (it sits between them at their height): static cube shadow, so the
  // lantern light stays inside the room — no leaks through the roof tiles, partitions or into the 后廊.
  const lampW = V3(...W(lampLocal.x, lampLocal.y, lampLocal.z));
  // housing = both lanterns' silk shells (one merged mesh); sourceRadius = silk body half-size (hex R 0.215)
  const palace = ctx.lights.addLamp({ position: lampW, color: LAMP_COLOR, intensity: 10, distance: 5.0, decay: 2, castShadow: true, priority: 10, flicker: 0.05, interior: true, name: 'hall-gongdeng',
    housing: silkPalaceMesh ? [silkPalaceMesh] : undefined, sourceRadius: 0.2, kind: 'lantern' });
  if (palace) { palace.shadow.radius = 4; palace.shadow.bias = -0.0012; }
  ctx.lights.addEmissive(K.silkPalace, { color: 0xffc488, intensity: 2.6, flicker: 0.08 });   // the glow IS the flame inside (no lamp in the lantern)
  ctx.lights.addEmissive(K.flame, { color: 0xffffff, intensity: 14, flicker: 0.35 });   // engine-driven: follows the interior clone
  // r3b: the wax round the wick glows (light scattered inside the candle top), flickering with the flame
  ctx.lights.addEmissive(K.candleTop, { color: 0xff7a3c, intensity: 4.5, flicker: 0.35 });
  // the two altar candles: a small warm pool on the 屏门, scroll and 案 top, so the 案's silhouette reads
  const cy = Math.max(flameTips[0].y, flameTips[1].y) + 0.01;
  ctx.lights.addLamp({ position: W(0, cy, AN_Z + 0.06), color: CANDLE_COLOR, intensity: 0.5, distance: 2.2, decay: 2, flicker: 0.45, interior: true, name: 'hall-altar-candles',
    sourceRadius: 0.012, kind: 'candle' });

  // porch drum lanterns (outside, under the porch ceiling), sway very slightly
  const porchL = [];
  for (const sx of [-1, 1]) {
    const L = LT.drumLantern({ lacquer: K.lacquerRed, silk: K.silkDrum, tassel: K.tassel, gilt: K.brass }, 1.12, tasselScale);
    L.group.position.set(sx * 1.55, 3.92, 3.86);
    L.group.rotation.y = sx * 0.4 + 0.1;
    porch.add(L.group); porchL.push({ g: L.group, ph: R() * 10, base: L.group.rotation.clone() });
    // the lantern sways: every part is transient for TAA; the gauze drum is the housing (prepass shell)
    L.group.traverse((o) => { if (o.isMesh) o.userData.taaLayer = true; });
    for (const sm of L.silk) { sm.userData.lampShell = true; sm.userData.prepassMaterial = SHELL_PREPASS(); }
    ctx.lights.addLamp({ parent: L.group, position: L.lightPos.clone(), color: LAMP_COLOR, intensity: 2.6, distance: 5.0, decay: 2, flicker: 0.08, name: 'porch-shadeng-' + (sx < 0 ? 'W' : 'E'),
      housing: L.silk, sourceRadius: 0.16, kind: 'lantern' });
  }
  ctx.lights.addEmissive(K.silkDrum, { color: 0xffc48a, intensity: 1.3, flicker: 0.08 });
  // r5 (art#12, lamp placement): a huanghuali 灯台 with a gauze-shaded candle stands inside the front lattice, east of
  // the open door. The two 宫灯 hang 4+ m behind the paper, so every pane received the same light (a flat orange
  // lightbox at night); this low, near lamp gives the paper bake (hall_joinery/glow.js: inverse-square + ray
  // visibility from every lamp in the hall) a real fall-off across the leaves (~1-1.5 EV from the nearest leaf to the
  // far west pair) and the open leaves / stand print on the paper. Unshadowed (the 4 cube maps are taken); short reach.
  {
    const D = LT.dengtai({ wood: K.hhl, shade: K.silkDrum, metal: K.brass, candle: K.candle });
    D.group.name = 'ih_dengtai';
    D.group.position.set(1.42, 0, 2.2); D.group.rotation.y = 0.12;
    hall.add(D.group);
    for (const sm of D.shade) { sm.userData.lampShell = true; sm.userData.prepassMaterial = SHELL_PREPASS(); }
    ctx.lights.addLamp({ parent: D.group, position: D.lightPos.clone(), color: CANDLE_COLOR, intensity: 0.55, distance: 3.4, decay: 2, flicker: 0.25, interior: true,
      name: 'hall-dengtai', housing: D.shade, sourceRadius: 0.09, kind: 'candle' });
    boxes.push({ min: [hx + 1.42 - 0.19, fy, hz + 2.2 - 0.19], max: [hx + 1.42 + 0.19, fy + 1.62, hz + 2.2 + 0.19] });
  }
  // r3b: dry leaves blown in from the garden, lying where the wind eddies: the west porch corner against the gable,
  // along the sill of the east 次间, and two that got past the open 明间 doors (the hall is swept, the porch less so).
  // Porch group (not interior-tagged); one merged mesh.
  {
    const bp = new Builder();
    O.dryLeaves(bp, 'leafDry', M(0, 0, 0), ctx.rand(4711), [
      { c: [-5.32, 3.25], r: [0.3, 0.32], n: 7 }, { c: [-5.5, 3.95], r: [0.12, 0.2], n: 3 },
      { c: [3.1, 3.0], r: [0.5, 0.07], n: 7 }, { c: [-4.3, 2.97], r: [0.25, 0.05], n: 2 },
      { c: [-0.9, 2.45], r: [0.25, 0.1], n: 1 }, { c: [0.75, 2.2], r: [0.2, 0.15], n: 1 },
    ]);
    const g = bp.merged('leafDry');
    if (g) { const lm = new THREE.Mesh(g, K.leafDry); lm.name = 'ih_leaves_dry'; lm.userData.noCastShadow = true; porch.add(lm); }
  }

  tlog('lanterns');
  if (tl.length) console.log('[interior_hall] timeline ' + tl.join(' '));
  if (ctx.params.get('ihprof') || ctx.params.get('ihgaps')) console.log('[interior_hall] task gaps ' + gaps.sort((x, y) => y[0] - x[0]).slice(0, 10).map((g) => g[0] + ':' + g[1]).join(' '));
  // ================================================================ tags, collision
  ctx.markInterior(hall);
  if (ctx.quality?.trueLeaves === false) { hall.traverse((o) => { if (o.isMesh) ctx.tag(o, { noCastShadow: true, noReflect: true }); }); }
  else if (ctx.quality?.pondReflLean) { hall.traverse((o) => { if (o.isMesh) ctx.tag(o, { noReflect: true }); }); }
  for (const bx of boxes) ctx.collision.addBox(bx.min, bx.max);

  // ================================================================ animation
  smoke.material.uniforms.uLampPos.value.copy(lampW);
  const intLod = ctx.quality?.interiorLodDist || 0;
  let hallVis = true;
  ctx.onUpdate((dt, t, env) => {
    if (intLod > 0 && ctx.registry.hjGlowDone !== false) {
      const p = ctx.camera.position;
      const d = Math.hypot(p.x - hx, p.y - (fy + 1.8), p.z - hz);
      const lim = Math.max(12.5, intLod * (ctx.lodScale || 1));
      if (hallVis && d > lim + 0.75) { hallVis = false; hall.visible = false; }
      else if (!hallVis && d < lim - 0.75) { hallVis = true; hall.visible = true; }
    }
    if (hallVis) {
      const on = smoothstep(0.08, 0.5, env.lamps);
      for (const f of flames) {
        const tt = t + f.ph;
        const fl = 1 + 0.08 * Math.sin(tt * 11.3) * Math.sin(tt * 6.7 + 1.3) + 0.05 * noise.noise2(tt * 4.0, 3.3);
        f.mesh.visible = on > 0.02;
        f.mesh.scale.set(0.75 + 0.25 * on, (0.4 + 0.6 * on) * fl, 0.75 + 0.25 * on);
        f.mesh.rotation.z = 0.06 * Math.sin(tt * 2.1); f.mesh.rotation.x = 0.05 * Math.sin(tt * 1.7 + 2.0);
      }
      glowMat.opacity = 0.42 * on * (1 + 0.06 * Math.sin(t * 9.1) * Math.sin(t * 5.3));
      for (const g of glows) g.visible = on > 0.02;
    }
    const wind = env.uniforms.uWind.value;
    for (const p of porchL) {
      const k = 0.6 + 0.8 * wind.z * (0.6 + 0.4 * wind.w);
      p.g.rotation.x = p.base.x + k * (0.010 * Math.sin(t * 0.83 + p.ph) + 0.005 * Math.sin(t * 1.91 + p.ph * 2.1));
      p.g.rotation.z = p.base.z + k * (0.008 * Math.sin(t * 0.71 + p.ph * 1.3) + 0.004 * Math.sin(t * 2.3 + p.ph));
      p.g.rotation.y = p.base.y + 0.01 * Math.sin(t * 0.3 + p.ph);
    }
  });

  // ---------------------------------------------------------------- helpers (closure)
  function worldBox(ext, x, z, ry) {
    const c = Math.abs(Math.cos(ry)), s = Math.abs(Math.sin(ry));
    const ex = (ext.max[0] - ext.min[0]) / 2, ez = (ext.max[2] - ext.min[2]) / 2;
    const cxl = (ext.max[0] + ext.min[0]) / 2, czl = (ext.max[2] + ext.min[2]) / 2;
    const cx2 = x + cxl * Math.cos(ry) + czl * Math.sin(ry), cz2 = z - cxl * Math.sin(ry) + czl * Math.cos(ry);
    const hx2 = ex * c + ez * s, hz2 = ex * s + ez * c;
    return { min: [hx + cx2 - hx2, fy + ext.min[1], hz + cz2 - hz2], max: [hx + cx2 + hx2, fy + Math.max(ext.max[1], 0.95), hz + cz2 + hz2] };
  }
}

/** r3b: corner cobweb. Hall-local anchors: apex in the three-way corner (屏门 face, east step column, the head of the
 *  screen under the tie beam), the sheet sagging across to the column face, along the screen head and out under the
 *  beam; two dusty strands hang from the web's rim. One merged geometry, one transparent DoubleSide material. */
function cobweb(K, R) {
  const web = A.makeCobweb(R);
  const mat = K.U(null, { map: web.map, color: 0xd8d4cc, roughness: 0.85, transparent: true, depthWrite: false, side: THREE.DoubleSide }, undefined, K.R3.sheet);
  mat.name = 'ih_cobweb';
  const apex = V3(2.096, 3.585, -2.775);
  const Bp = V3(2.138, 3.14, -2.685), Cp = V3(1.6, 3.598, -2.772), Dp = V3(1.9, 3.5, -2.62);
  const NU = 14, NV = 16, pos = [], uv = [], idx = [];
  const edge = (v) => { const a = 1 - v; return V3(a * a * Bp.x + 2 * a * v * Dp.x + v * v * Cp.x, a * a * Bp.y + 2 * a * v * Dp.y + v * v * Cp.y, a * a * Bp.z + 2 * a * v * Dp.z + v * v * Cp.z); };
  for (let i = 0; i <= NU; i++) for (let j = 0; j <= NV; j++) {
    const u = i / NU, v = j / NV, e = edge(v);
    const p = apex.clone().lerp(e, u);
    p.y -= 0.045 * Math.sin(Math.PI * u) * Math.sin(Math.PI * v) * (0.6 + 0.4 * u);   // the sheet sags in the middle
    p.z += 0.012 * Math.sin(Math.PI * u) * Math.sin(Math.PI * v);
    pos.push(p.x, p.y, p.z); uv.push(web.webU[0] + v * (web.webU[1] - web.webU[0]), u);
  }
  for (let i = 0; i < NU; i++) for (let j = 0; j < NV; j++) { const a = i * (NV + 1) + j, b2 = a + NV + 1; idx.push(a, b2, a + 1, a + 1, b2, b2 + 1); }
  // hanging strands: narrow ribbons (2.4 cm wide: the strand + its dust halo) from two rim points
  for (const [v0, len, sw] of [[0.3, 0.16, 0.004], [0.46, 0.27, -0.008], [0.62, 0.11, 0.006], [0.8, 0.2, -0.004]]) {
    const top = edge(v0), base0 = pos.length / 3;
    for (let k = 0; k <= 8; k++) {
      const t = k / 8, y = top.y - 0.04 * 0.6 - len * t, x = top.x + sw * t * t;
      for (const s of [-1, 1]) { pos.push(x + s * 0.012, y, top.z + 0.003 * t); uv.push(web.strandU[0] + (s > 0 ? 1 : 0) * (web.strandU[1] - web.strandU[0]), t); }
    }
    for (let k = 0; k < 8; k++) { const a = base0 + k * 2; idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx); g.computeVertexNormals();
  prep(g);
  const m = new THREE.Mesh(g, mat);
  m.name = 'ih_cobweb';
  m.renderOrder = 3;
  m.userData.noAO = true; m.userData.noShadow = true; m.userData.noRainOcc = true; m.userData.noReflect = true;
  return m;
}

/** r3b: vertical emissive ramp for the candle top band (uv.y 0 dark .. 1 = rim and melt pool, bright). */
function waxGlowTexture() {
  const c = document.createElement('canvas'); c.width = 4; c.height = 64;
  const x = c.getContext('2d'), img = x.createImageData(4, 64);
  for (let j = 0; j < 64; j++) {
    const v = 1 - (j + 0.5) / 64, e = Math.pow(v, 3.2);          // canvas row 0 = v 1 (flipY)
    for (let i = 0; i < 4; i++) { const k = (j * 4 + i) * 4; img.data[k] = img.data[k + 1] = img.data[k + 2] = Math.round(255 * Math.pow(e, 1 / 2.2)); img.data[k + 3] = 255; }
  }
  x.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Radial falloff (gaussian core + long soft tail) for the candle glow cards. */
function glowTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const x = c.getContext('2d'), img = x.createImageData(128, 128);
  for (let j = 0; j < 128; j++) for (let i = 0; i < 128; i++) {
    const u = (i + 0.5) / 64 - 1, v = ((j + 0.5) / 64 - 1) * 1.0, r2 = u * u + v * v;
    const a = Math.max(0, Math.min(1, 0.55 * Math.exp(-r2 * 14) + 0.45 * Math.exp(-r2 * 4.2) * (1 - Math.min(1, r2))));
    const k = (j * 128 + i) * 4; img.data[k] = img.data[k + 1] = img.data[k + 2] = Math.round(255 * a); img.data[k + 3] = 255;
  }
  x.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.NoColorSpace;
  return t;
}

// one shared normal material for lantern shells in the prepass (smoothness 0.15: silk / gauze are matt)
let _shellPrepass = null;
function SHELL_PREPASS() {
  if (!_shellPrepass) { _shellPrepass = new THREE.MeshNormalMaterial({ side: THREE.DoubleSide }); _shellPrepass.blending = THREE.NoBlending; _shellPrepass.opacity = 0.15; _shellPrepass.userData.smoothness = 0.15; }
  return _shellPrepass;
}

// ==================================================================== materials
/**
 * ONE shader configuration for (almost) everything: K.U(libTextures, props) clones the library's furniture-wood
 * material (MeshPhysical + clearcoat, library patch: ORM ambient occlusion, world macro variation, sky-visibility
 * for reflections indoors, specular AA) and binds ALL six map slots (map, normal, ORM roughness, ORM metalness,
 * emissive) — from the library recipe named, from our own canvases, or 1x1 neutral textures — plus a per-vertex
 * wear patch (aWear: hand polish, joint grime, scuffs). Since the defines and the patch never differ, every
 * material compiles to the same program; only uniforms/textures change.
 */
// r3b library presets per material family (mats.upgrade opts). detail: world-space micro relief below ~2 m (wood
// fibres, metal grain, weave); wear: curvature arrises (+ lighter / polished), concave cavities (dirt, tarnish, wax),
// hairline scratches; foot band unused (our own aWear does the floor band). Arrays = [height m, albedo, rough,
// feature m, stretch, pores, -, fade m].
const NOWEAR = { edge: 0, cavity: 0, scratch: 0, footAmt: 0 };
const FAM = {
  zitan: { wear: { edge: 0.7, tint: [1.4, 1.25, 1.15], cavity: 0.65, cavTone: 0.7, cavRough: 0.14, scratch: 0.7, footAmt: 0 } },
  // r5: 黄花梨 arrises are handled, not chipped: the rubbed edge goes a touch deeper amber (包浆), never paler
  hhl: { wear: { edge: 0.6, tint: [1.04, 0.95, 0.84], cavity: 0.75, cavTone: 0.62, cavRough: 0.14, scratch: 0.5, footAmt: 0 } },
  jumu: { wear: { edge: 0.8, tint: [1.22, 1.15, 1.07], cavity: 0.7, cavTone: 0.72, cavRough: 0.14, scratch: 0.6, footAmt: 0 } },
  bark: { detail: 'wood', wear: { edge: 0.3, tint: [1.1, 1.08, 1.05], cavity: 0.5, cavTone: 0.7, scratch: 0, footAmt: 0 } },
  // old metal: rubbed bright on every arris and ridge, tarnish / wax black in the recesses, fine casting grain
  metal: { detail: 'metal', wear: { edge: 0.9, tint: [1.35, 1.3, 1.2], cavity: 0.85, cavTone: 0.42, cavRough: 0.22, scratch: 0.8, footAmt: 0 } },
  // glaze: no 'wear' lightening, only grime pooling in the foot / under the lip; the orange peel is in the normal map
  glaze: { detail: [0.000012, 0.01, 0.05, 0.0018, 1, 0, 0, 1.4], wear: { edge: 0, cavity: 0.4, cavTone: 0.8, cavRough: 0.06, scratch: 0.3, footAmt: 0 } },
  lacquer: { detail: { preset: 'metal', scale: 0.45 }, wear: { edge: 0.6, tint: [1.6, 1.3, 1.1], cavity: 0.75, cavTone: 0.55, cavRough: 0.15, scratch: 0.6, footAmt: 0 } },
  fabric: { detail: 'fabric', wear: { edge: 0.35, tint: [1.12, 1.1, 1.06], cavity: 0.5, cavTone: 0.7, cavRough: 0.05, scratch: 0, footAmt: 0 } },
  paper: { detail: { preset: 'fabric', scale: 0.8 }, wear: { edge: 0.45, tint: [0.9, 0.86, 0.78], cavity: 0.35, cavTone: 0.8, scratch: 0, footAmt: 0 } },
  sheet: { detail: { preset: 'fabric', scale: 0.6 }, wear: NOWEAR },
  stone: { detail: 'stone', wear: { edge: 0.55, tint: [1.12, 1.1, 1.08], cavity: 0.65, cavTone: 0.6, cavRough: 0.12, scratch: 0.15, footAmt: 0 } },
  clay: { detail: { preset: 'stone', scale: 0.5 }, wear: { edge: 0.5, tint: [1.1, 1.05, 1.0], cavity: 0.5, cavTone: 0.7, scratch: 0.2, footAmt: 0 } },
  soft: { detail: 'plaster', wear: NOWEAR },
  plant: { detail: { preset: 'fabric', scale: 0.5 }, wear: { edge: 0, cavity: 0.35, cavTone: 0.7, scratch: 0, footAmt: 0 } },
  glow: { detail: [0, 0, 0, 0.001, 1, 0, 0, 0.01], wear: NOWEAR },
};
// translucency (library SSS): wax and ivory scatter (volume), leaves / petals / lantern silk transmit (sheet)
// r3b program budget: the 'volume' mode costs its own program set (~3 incl. prepass / interior variants) for two
// candles; in 'sheet' mode the flame's lamp (above the wax, grazing the sides from behind) is transmitted down the
// candle — the light scattered in the wax — and it shares the leaves' program. Ivory knobs: no SSS (too small).
const SSS_WAX = { mode: 'sheet', color: 0xff8a5a, strength: 0.45 };
const SSS_LEAF = { mode: 'sheet', color: 0xd8f090, strength: 0.9 };
const SSS_PETAL = { mode: 'sheet', color: 0xffd890, strength: 0.8 };

async function makeMaterials(ctx, tick = async () => {}) {
  const { mats } = ctx;
  const PX = A.PX;
  const lin = (r, g, b) => new THREE.Color().setRGB(r, g, b);
  // r3b: K.U(lib, props, grade, r3) — r3 = library round-3 features for this material (mats.upgrade: detail preset,
  // wear values, sss). Every clone of wood_zitan inherits zitan's detail 'wood' (fibres) + arris wear (x1.4 lighter):
  // right for the woods, wrong for glaze / metal / silk, so each family gets its own preset. The program key only
  // depends on WHICH features are on (D detail, E wear always on here; T sheet / V volume SSS add one program each),
  // preset values are uniforms. upgrade() re-attaches the library patch, so it runs BEFORE our wearPatch chain.
  const noSSS = ctx.params?.get('ihsss') === '0', noR3 = ctx.params?.get('ihr3') === '0';
  const U = (lib, props = {}, grade, r3) => {
    const t = lib ? mats.textures(lib) : null;
    const m = mats.clone('wood_zitan', {
      map: t?.map || PX.white(), normalMap: t?.normalMap || PX.normal(), roughnessMap: t?.orm || PX.orm(),
      metalnessMap: t?.orm || PX.orm(), emissiveMap: PX.black(),
      color: 0xffffff, roughness: 1, metalness: 0, clearcoat: 0.001, clearcoatRoughness: 0.5,
      sheen: 0, iridescence: 0, transmission: 0, anisotropy: 0, emissive: 0x000000, emissiveIntensity: 1,
      normalScale: [1, 1], envMapIntensity: 1, side: THREE.FrontSide, transparent: false, opacity: 1,
      ...props,
    });
    m.name = 'ih_' + (lib || 'canvas');
    // r5 (rockery census: ih programs at exactly 16 samplers with every FX): metalness is read from the ORM texel the
    // roughness map already fetched (.b; every ih material bound the SAME texture to both slots), one sampler less,
    // same single program. Photo mode keys metals by name and falls back to the roughness map (fx/photomode).
    if (m.roughnessMap) m.metalnessMap = null;
    // A/B: ?ihsss=0 drops the SSS opt-ins (one program each for sheet / volume), ?ihr3=0 skips every r3b preset
    if (r3 && noSSS && r3.sss) { r3 = { ...r3 }; delete r3.sss; }
    if (r3 && mats.upgrade && !noR3) mats.upgrade(m, r3);
    return wearPatch(m, grade);
  };
  const K = { U, R3: FAM };
  // (No anisotropy: three's derivative-based tangent frame degenerates on tiny parts — needles, orchid leaves —
  // and the NaNs bloom into white fireflies. The chatoyance was not worth it.)
  // ---- furniture woods: three clearly different timbers. 黄花梨 golden honey-amber (barely tinted: the library
  // recipe is right), 榉木 aged to a deep red-brown, 紫檀 near-black aubergine with a satin polish. Satin, not gloss:
  // Ming pieces were waxed / rubbed (擦漆), and interior variants scale the clearcoat down further.
  // r3: the r2 tints crushed the library colours (黄花梨 x(0.5,0.36,0.18) = saturated orange; 紫檀 x2.1 red = mahogany
  // with bright 金星 pin-dots). The recipes are already close to target: 黄花梨 mean ~ lin(0.285,0.14,0.057) ->
  // golden brown #8f6638; 紫檀 ~ lin(0.027,0.008,0.0085) -> near-black purple-brown. Grades: HHL streak contrast 0.62
  // (+ UVs stretched 2.5x along the grain in the Builder: the domain-warped squiggles become long, quiet figure);
  // zitan texel clamped below the 金星 flecks (pores stay darker than the wood, never red). Satin wax: roughness
  // 0.35-0.5 with a low-frequency rubbed-polish map and faint hairline scratches.
  K.zitan = U('wood_zitan', { color: lin(0.86, 1.05, 0.95), roughness: 1.6, specularIntensity: 0.7, clearcoat: 0.08, clearcoatRoughness: 0.32 },
    { mean: [0.027, 0.008, 0.0085], k: 1.0, max: [0.037, 0.0112, 0.0118], pol: [0.09, 3.2, 0.03, 0.5], dust: { amount: 0.07, minY: 0.84, up: 0.9, speck: 0.5 } }, FAM.zitan);
  // r5 (arch#3 / detail#18): retargeted by its IN-RENDER ratio to the 圈椅 and the 方砖, not by an albedo number: lit faces
  // ~sRGB (125, 83, 46) under the hall's day exposure (r3b read (150, 105, 62): pale honey, new beech). Albedo -25..-50 %
  // (more off blue than red = deeper amber-brown), figure contrast up (k 1.15: darker pores and streaks), a few 鬼脸 knot
  // figures per piece (fig), and 包浆 (bao): where hands polish (arms, crest rails, table rims; aWear.z < 0) the wood goes
  // a deeper, glossier amber instead of paler. Waxed satin ~0.42 (polished rims ~0.25-0.3, never a mirror).
  K.hhl = U('wood_huanghuali', { color: lin(0.32, 0.212, 0.118), roughness: 1.05, specularIntensity: 0.65, clearcoat: 0.06, clearcoatRoughness: 0.38 },
    { mean: [0.285, 0.14, 0.057], k: 1.1, pol: [0.22, 2.8, 0.05, 0.6], bao: [0.82, 0.72, 0.6, 0.3], fig: [1.0, 0.5, 0.3, 2.6], figS: [1 / 0.3, 1 / 1.6] }, FAM.hhl);
  // r5 (detail#18): 榉木 a touch deeper and less orange, figure contrast up, an occasional knot (sparser than 黄花梨)
  K.jumu = U('wood_jumu', { color: lin(0.39, 0.3, 0.3), roughness: 1.15, specularIntensity: 0.8, clearcoat: 0.05, clearcoatRoughness: 0.5 },
    { mean: [0.28, 0.112, 0.05], k: 1.0, pol: [0.2, 2.6, 0.05, 0.5], bao: [0.9, 0.82, 0.74, 0.25], fig: [0.7, 0.25, 0.32, 2.4], figS: [1, 1] }, FAM.jumu);
  K.lframe = K.zitan;
  await tick('mat:woods');
  K.bark = U('wood_exterior', { color: lin(0.55, 0.45, 0.38), roughness: 1.0 }, undefined, FAM.bark);
  // ---- metals & glazes & lacquer (library textures)
  // r3 metals: old brass desaturated toward F0 ~ (0.58,0.42,0.24) (tarnished, not yellow plastic), roughness 0.3-0.6
  // varied by a rubbed map, dark patina speckle everywhere, cavities brown-black / ridges bright (lathe concavity in
  // the Builder). Bronze (炉瓶三事 + candlesticks, Ming): warm 'pig-liver' brown patina, green crust and bright
  // worn metal calmed (contrast 0.55).
  K.brass = U('brass', { color: lin(1.1, 1.35, 2.9), metalness: 1, roughness: 1.15 }, { mean: [0.53, 0.31, 0.083], k: 0.8, pol: [0.25, 9, 0.08, 0.5], pat: [0.6, 70, 0.55] }, FAM.metal);
  K.bronze = U('bronze', { color: lin(1.65, 1.05, 0.85), metalness: 1, roughness: 0.85 }, { mean: [0.06, 0.04, 0.022], k: 0.75, max: [0.5, 0.3, 0.075], pol: [0.2, 7, 0.06, 0.3], pat: [0.45, 55, 0.4] }, FAM.metal);
  K.dark = U('iron', { metalness: 1, roughness: 1.0 }, undefined, FAM.metal);
  K.pewter = U('iron', { color: lin(1.5, 1.52, 1.56), metalness: 1, roughness: 0.95 }, { pat: [0.35, 60, 0.3], pol: [0.2, 8, 0.05, 0.4] }, FAM.metal);   // soft grey pewter, dulled
  // r5 (arch#10): 铜套足 foot sleeves — dark old brass, tarnished olive-brown (F0 ~(0.31, 0.2, 0.09)), heavy patina
  // speckle, roughness ~0.45-0.6; only the top rim keeps a rubbed polish, the floor line is dirty (per-vertex wear in
  // furniture.quanyi). The library 'metal' arris brightening is cut (a sleeve is all curvature and read as a white cap).
  K.brassFoot = U('brass', { color: lin(0.7, 0.72, 1.1), metalness: 1, roughness: 1.3 }, { mean: [0.53, 0.31, 0.083], k: 0.7, pol: [0.15, 9, 0.04, 0.25], pat: [0.85, 75, 0.6] },
    { ...FAM.metal, wear: { edge: 0.2, tint: [1.1, 1.06, 1.0], cavity: 0.9, cavTone: 0.4, cavRough: 0.25, scratch: 0.35, footAmt: 0 } });
  K.brassFoot.name = 'ih_brass_foot';
  for (const k of ['brass', 'bronze', 'dark', 'pewter', 'brassFoot']) K[k].userData.metal = true;
  K.celadon = U('ceramic_celadon', { color: lin(0.66, 0.8, 0.7), roughness: 1.0, clearcoat: 0.45, clearcoatRoughness: 0.12 }, undefined, FAM.glaze);   // deeper 粉青, less mint
  K.white = U('ceramic_white', { color: lin(0.86, 0.86, 0.82), roughness: 1.0, clearcoat: 0.35, clearcoatRoughness: 0.1 }, { max: [0.78, 0.78, 0.76] }, FAM.glaze);
  K.ivory = U('ceramic_white', { color: lin(0.66, 0.56, 0.4), roughness: 1.6, clearcoat: 0.25, clearcoatRoughness: 0.3 }, undefined, FAM.clay);   // aged ivory / bone knobs
  K.lacquer = U('lacquer_black', { roughness: 1.0, clearcoat: 0.45, clearcoatRoughness: 0.18 }, undefined, FAM.lacquer);
  K.lacquerRed = U('lacquer_red', { roughness: 1.0, clearcoat: 0.45, clearcoatRoughness: 0.18 }, undefined, FAM.lacquer);
  // 剔红 carved cinnabar: deeper, browner red than polished lacquer, satin (the carving is never glossy)
  K.tihong = U('lacquer_red', { color: lin(0.5, 0.3, 0.27), roughness: 1.6, clearcoat: 0.1, clearcoatRoughness: 0.45 }, undefined, FAM.lacquer);
  const WAX = { ...FAM.soft, detail: { preset: 'plaster', scale: 0.4 }, sss: SSS_WAX };
  K.candle = U('candle', { color: 0x8a2a1c, roughness: 0.8, clearcoat: 0.2, clearcoatRoughness: 0.3 }, undefined, WAX);
  K.candleTop = U('candle', { color: 0x8a2a1c, roughness: 0.8, clearcoat: 0.2, clearcoatRoughness: 0.3, emissiveMap: waxGlowTexture(), emissive: 0xff7a3c, emissiveIntensity: 0 }, undefined, WAX);
  K.candleTop.name = 'ih_candle_top';
  await tick('mat:metals');
  const broc = A.makeBrocade(ctx.rand(17)); broc.map.repeat.set(10.4, 10.4); broc.normal.repeat.set(10.4, 10.4);
  // r3: brocade desaturated ~30% (old silk, faded), silk sheen (one extra program: USE_SHEEN, shared with the tassels)
  K.brocade = U(null, { map: broc.map, normalMap: broc.normal, normalScale: [0.6, 0.6], roughness: 0.7, sheen: 0.55, sheenRoughness: 0.45, sheenColor: new THREE.Color(0.85, 0.74, 0.58) }, { sat: 0.88 }, FAM.fabric);   // r5: woven + faded in the canvas itself
  // r5: cushion piping — a muted dark madder silk cord (the tassel red read as a bright stripe)
  K.piping = U('fabric_silk', { color: lin(0.11, 0.045, 0.03), roughness: 1.15, sheen: 0.45, sheenRoughness: 0.45, sheenColor: new THREE.Color(0.3, 0.14, 0.1) }, undefined, FAM.fabric);
  K.cloth = U('fabric_brocade', { color: lin(0.32, 0.4, 0.62), roughness: 1.0, normalScale: [0.6, 0.6] }, undefined, FAM.fabric);
  K.tassel = U('fabric_silk', { color: lin(0.26, 0.02, 0.018), roughness: 1.15, sheen: 0.5, sheenRoughness: 0.4, sheenColor: new THREE.Color(0.42, 0.1, 0.08) }, undefined, FAM.fabric);
  await tick('mat:brocade');
  K.paper = U('paper_plain', { roughness: 1.0 }, undefined, FAM.paper);
  K.moss = U('moss', { color: lin(0.42, 0.48, 0.3), roughness: 1.0 }, undefined, FAM.plant);
  K.stone = U('stone_taihu', { color: lin(0.05, 0.048, 0.05), roughness: 0.72, specularIntensity: 0.8 }, undefined, FAM.stone);   // 灵璧石: jet black, waxy, polished by handling
  K.taihu = U('stone_taihu', { color: lin(0.5, 0.5, 0.52), roughness: 1.0 }, undefined, FAM.stone);           // penjing: pale grey 太湖石
  K.zisha = U('ink_stone', { color: lin(1.6, 0.85, 0.6), roughness: 1.3, normalScale: [0.5, 0.5] }, undefined, FAM.clay);   // 紫砂: fine sandy clay, matt
  K.ash = U('paper_plain', { color: lin(0.26, 0.25, 0.235), roughness: 1, normalScale: [2, 2] }, undefined, FAM.soft);   // grey incense ash, not paper-white
  // ---- plants
  K.leaf = U(null, { color: 0x2c4a22, roughness: 0.62, clearcoat: 0.05, clearcoatRoughness: 0.4 }, undefined, { ...FAM.plant, sss: SSS_LEAF });
  K.flower = U(null, { color: lin(0.5, 0.56, 0.3), roughness: 0.6 }, undefined, { ...FAM.plant, sss: SSS_PETAL });
  K.osmFl = U(null, { color: 0xe39a2a, roughness: 0.6 }, undefined, { ...FAM.plant, sss: SSS_PETAL });
  // r3b: dry fallen leaves (porch): papery, matt, a little translucent
  K.leafDry = U(null, { map: A.makeDryLeaf(ctx.rand(91)), roughness: 0.78 }, undefined, { ...FAM.plant, sss: { mode: 'sheet', color: 0xffc080, strength: 0.6 } });
  // ---- canvases
  const cane = A.makeCane(ctx.rand(5)); cane.map.repeat.set(4.2, 4.2); cane.normal.repeat.set(4.2, 4.2);
  K.cane = U(null, { map: cane.map, normalMap: cane.normal, normalScale: [0.8, 0.8], roughness: 0.6 }, undefined, FAM.bark);
  // 青花: painted cobalt (brush strokes, under-glaze bleed, heaping-and-piling spots), blue-grey glaze with an
  // orange-peel normal + pinholes, unglazed foot ring. Albedo clamped <= 0.8 linear (no bloom / AO halo).
  await tick('mat:cane');
  const bwTex = A.makeBlueWhite(ctx.rand(11), O.VASE_BANDS);
  await tick('mat:bw');
  // r5 (detail#20): glaze albedo held to ~0.7-0.75 (it read paper-white beside the dark 案), slightly bluish; the bubbled
  // glaze is a touch less mirror-like
  K.bw = U(null, { map: bwTex.map, normalMap: bwTex.normal, normalScale: [0.4, 0.4], color: lin(0.92, 0.95, 0.98), roughness: 0.16, clearcoat: 0.62, clearcoatRoughness: 0.08 },
    { max: [0.7, 0.73, 0.77] }, FAM.glaze);
  const bw2 = A.makeBlueWhite(ctx.rand(12), [{ v0: 0.02, v1: 0.12, kind: 'lines' }, { v0: 0.3, v1: 0.62, kind: 'lotus', n: 3 }, { v0: 0.7, v1: 0.8, kind: 'waves' }], 768, 384);
  K.bw2 = U(null, { map: bw2.map, normalMap: bw2.normal, normalScale: [0.35, 0.35], color: lin(0.92, 0.95, 0.98), roughness: 0.16, clearcoat: 0.62, clearcoatRoughness: 0.08 },
    { max: [0.7, 0.73, 0.77] }, FAM.glaze);
  await tick('mat:bw2');
  const marble = A.makeMarble(ctx.rand(13));
  K.marble = U(null, { map: marble.map, roughnessMap: marble.orm, metalnessMap: marble.orm, roughness: 1, clearcoat: 0.5, clearcoatRoughness: 0.06 }, undefined, { ...FAM.glaze, detail: { preset: 'stone', scale: 0.3 } });
  await tick('mat:marble');
  const panels = A.makeLanternPanels(ctx.rand(21));
  K.silkPalace = U(null, { map: panels.map, emissiveMap: panels.glow, emissive: 0xffcf9a, emissiveIntensity: 0, roughness: 0.8 }, undefined, FAM.sheet);
  K.silkPalace.name = 'ih_silk_palace'; K.silkPalace.userData.translucency = 0.55;   // GI / photo mode: lantern silk sheet
  await tick('mat:panels');
  const drum = A.makeDrumLantern(ctx.rand(22));
  K.silkDrum = U(null, { map: drum.map, emissiveMap: drum.glow, emissive: 0xffc48a, emissiveIntensity: 0, roughness: 0.85 }, undefined, FAM.sheet);
  K.silkDrum.name = 'ih_gauze_silk_drum'; K.silkDrum.userData.translucency = 0.6;
  await tick('mat:drum');
  // ---- flame & ember: emissive only (opaque teardrop; bloom does the glow)
  K.flame = U(null, { color: 0x000000, emissiveMap: A.flameGradient(), emissive: 0xffffff, emissiveIntensity: 0, roughness: 1 }, undefined, FAM.glow);
  K.ember = U(null, { color: 0x000000, emissive: lin(1, 0.3, 0.07), emissiveIntensity: 1.6, roughness: 1 }, undefined, FAM.glow);
  // ---- plaque
  K.plaqueFrame = U('lacquer_black', { color: 0x1a0f0c, roughness: 1.4, clearcoat: 0.25, clearcoatRoughness: 0.4 }, undefined, FAM.lacquer);
  return K;
}

/** Per-vertex wear (aWear: x albedo, y warmth, z roughness offsets; 0 = neutral, so meshes without the
 *  attribute read the neutral default). Chained after the library patch; one fixed cache key.
 *  r3 per-material uniforms (same program for all — values differ only):
 *   uIhMap  (rgb texel mean, k)  contrast of the albedo map around its mean (k < 1 calms streaky figure)
 *   uIhMax  (rgb)                clamp of the albedo texel (kills bright flecks, e.g. zitan 金星 pin-dots)
 *   uIhPol  (x roughness ±, y 1/m frequency, z albedo ±, w scratch amount)  low-frequency rubbed-polish map in
 *           piece space (hall-local metres): waxed tops are never uniformly glossy; faint hairline scratches. */
function wearPatch(m, grade = {}) {
  const prev = m.onBeforeCompile, prevKey = m.customProgramCacheKey;
  const mean = grade.mean || [0.5, 0.5, 0.5], mx = grade.max || [64, 64, 64], pol = grade.pol || [0, 3, 0, 0], pat = grade.pat || [0, 50, 0, 0];
  const sat = grade.sat ?? 1;
  const bao = grade.bao || [1, 1, 1, 0], fig = grade.fig || [0, 0, 0.3, 2], figS = grade.figS || [1, 1];
  const U = {
    uIhMap: { value: new THREE.Vector4(mean[0], mean[1], mean[2], grade.k ?? 1) },
    uIhMax: { value: new THREE.Vector3(mx[0], mx[1], mx[2]) },
    uIhPol: { value: new THREE.Vector4(pol[0], pol[1], pol[2], pol[3] || 0) },
    uIhPat: { value: new THREE.Vector4(pat[0], pat[1], pat[2], pat[3] || 0) },
    uIhSat: { value: sat },
    // r5: 包浆 tint where the per-vertex wear says 'hand polish' (rgb multiplier at full polish, w = roughness cut)
    uIhBao: { value: new THREE.Vector4(bao[0], bao[1], bao[2], bao[3]) },
    // r5: 鬼脸 knot figure (x amount, y probability per cell, z cell length m along the grain, w elongation along the
    // grain); uIhFigS converts the key's metric-but-scaled UVs back to metres
    uIhFig: { value: new THREE.Vector4(fig[0], fig[1], fig[2], fig[3]) },
    uIhFigS: { value: new THREE.Vector2(figS[0], figS[1]) },
    // r5 (detail#20): fine dust on up-facing tops (x amount, y min height m (hall-local), z up-facing threshold, w speck
    // contrast) with clean footprints where objects stand (uIhClean: up to 6 axis-aligned ellipses x, z, rx, rz)
    uIhDust: { value: new THREE.Vector4(...(grade.dust ? [grade.dust.amount, grade.dust.minY ?? 0.5, grade.dust.up ?? 0.85, grade.dust.speck ?? 0.5] : [0, 0, 1, 0])) },
    uIhClean: { value: Array.from({ length: 6 }, () => new THREE.Vector4(0, 0, 0, 0)) },
  };
  m.userData.ihU = U;
  m.onBeforeCompile = function (sh, r) {
    if (prev) prev.call(this, sh, r);
    Object.assign(sh.uniforms, U);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 aWear;\nvarying vec3 vIhWear;\nvarying vec3 vIhP;\nvarying vec2 vIhUv;\nvarying vec3 vIhN;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvIhWear = aWear; vIhP = position; vIhUv = uv; vIhN = normal;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
varying vec3 vIhWear; varying vec3 vIhP; varying vec2 vIhUv; varying vec3 vIhN;
uniform vec4 uIhMap; uniform vec3 uIhMax; uniform vec4 uIhPol; uniform vec4 uIhPat; uniform float uIhSat;
uniform vec4 uIhBao; uniform vec4 uIhFig; uniform vec2 uIhFigS; uniform vec4 uIhDust; uniform vec4 uIhClean[ 6 ];
float ihH( vec3 p ) { p = fract( p * 0.3183099 + 0.1 ); p *= 17.0; return fract( p.x * p.y * p.z * ( p.x + p.y + p.z ) ); }
float ihN( vec3 x ) { vec3 i = floor( x ), f = fract( x ); f = f * f * ( 3.0 - 2.0 * f );
  return mix( mix( mix( ihH( i ), ihH( i + vec3( 1, 0, 0 ) ), f.x ), mix( ihH( i + vec3( 0, 1, 0 ) ), ihH( i + vec3( 1, 1, 0 ) ), f.x ), f.y ),
              mix( mix( ihH( i + vec3( 0, 0, 1 ) ), ihH( i + vec3( 1, 0, 1 ) ), f.x ), mix( ihH( i + vec3( 0, 1, 1 ) ), ihH( i + vec3( 1, 1, 1 ) ), f.x ), f.y ), f.z ); }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
{ vec3 ihT = diffuseColor.rgb / max( diffuse, vec3( 1e-4 ) );
  ihT = min( mix( uIhMap.rgb, ihT, uIhMap.w ), uIhMax );
  diffuseColor.rgb = ihT * diffuse;
  diffuseColor.rgb = mix( vec3( dot( diffuseColor.rgb, vec3( 0.2126, 0.7152, 0.0722 ) ) ), diffuseColor.rgb, uIhSat ); }
// r5 鬼脸 figure: sparse knots (one per cell with probability uIhFig.y), each a dark eye inside swirling growth rings,
// elongated along the grain; rings fade with the pixel footprint (no moire)
if ( uIhFig.x > 0.0 ) {
  vec2 ihM = vIhUv * uIhFigS;
  vec2 ihCs = vec2( uIhFig.z, uIhFig.z * 0.5 );
  vec2 ihC0 = floor( ihM / ihCs );
  float ihK = 0.0, ihE = 0.0;
  for ( int i = -1; i <= 1; i ++ ) for ( int j = -1; j <= 1; j ++ ) {
    vec2 c = ihC0 + vec2( float( i ), float( j ) );
    float h = ihH( vec3( c, 7.7 ) );
    if ( h > uIhFig.y ) continue;
    vec2 ctr = ( c + 0.15 + 0.7 * vec2( ihH( vec3( c, 1.3 ) ), ihH( vec3( c, 2.9 ) ) ) ) * ihCs;
    float el = uIhFig.w * ( 0.7 + 0.6 * ihH( vec3( c, 5.3 ) ) );
    vec2 d = ihM - ctr; d.x /= el;
    float sz = 0.008 + 0.014 * ihH( vec3( c, 4.1 ) );
    float dl = length( d ), r = dl / sz;
    if ( r > 3.2 ) continue;
    float a = atan( d.y, d.x );
    // irregular, swirling growth rings (never a bull's-eye): angular harmonics + noise warp the radius
    float wob = 0.32 * sin( a * 2.0 + h * 40.0 ) + 0.18 * sin( a * 3.0 + h * 17.0 ) + 0.3 * ( ihN( vec3( d * 260.0, h * 9.0 ) ) - 0.5 );
    float rr = dl * ( 1.0 + wob );
    float per = 0.0024 + 0.0018 * ihH( vec3( c, 6.1 ) );
    float ring = 0.5 + 0.5 * cos( rr * 6.2832 / per );
    ring = mix( 0.5, ring, 1.0 - smoothstep( per * 0.2, per * 0.55, fwidth( rr ) ) );
    float area = 1.0 - smoothstep( 0.35, 1.5, r * ( 1.0 + 0.5 * wob ) );
    // the dark 'flame' tail the knot drags along the grain on both sides
    float tail = exp( - abs( d.y ) / ( sz * ( 0.12 + 0.1 * ihN( vec3( d.x * 120.0, h, 3.0 ) ) ) ) ) * ( 1.0 - smoothstep( sz * 0.6, sz * 3.0, abs( d.x ) ) );
    ihK = max( ihK, max( area * ( 0.22 + 0.3 * ring ), tail * 0.45 ) );
    ihE = max( ihE, 1.0 - smoothstep( 0.05, 0.22, r * ( 1.0 + 0.6 * wob ) ) );
  }
  diffuseColor.rgb *= mix( vec3( 1.0 ), vec3( 0.68, 0.55, 0.43 ), clamp( ihK * uIhFig.x, 0.0, 1.0 ) );
  diffuseColor.rgb *= mix( vec3( 1.0 ), vec3( 0.45, 0.33, 0.25 ), clamp( ihE * uIhFig.x, 0.0, 1.0 ) );
}
float ihPol = 0.0, ihScr = 0.0;
if ( uIhPol.x + uIhPol.z + uIhPol.w > 0.0 ) {
  vec3 q = vIhP * uIhPol.y;
  ihPol = ihN( q ) * 0.62 + ihN( q * 2.37 + 7.1 ) * 0.38 - 0.5;
  // hairline scratches: thin random-direction lines (stretched noise), only a few percent of the surface
  vec3 qs = vIhP * vec3( 9.0, 9.0, 9.0 );
  float sA = ihN( vec3( qs.x * 0.15, qs.y * 0.15, qs.z * 40.0 ) ), sB = ihN( vec3( qs.x * 40.0 + 3.1, qs.y * 0.2, qs.z * 0.15 ) );
  ihScr = uIhPol.w * ( smoothstep( 0.93, 0.985, sA ) + smoothstep( 0.94, 0.99, sB ) ) * smoothstep( 0.35, 0.65, ihN( vIhP * 4.0 + 2.0 ) );
  diffuseColor.rgb *= 1.0 + uIhPol.z * ihPol * 2.0 + 0.25 * ihScr;
}
// metal patina speckle (x amount, y 1/m, z metalness loss in the spots): dark brown-black, matt, sunken
float ihSpot = 0.0;
if ( uIhPat.x > 0.0 ) {
  float sp = ihN( vIhP * uIhPat.y ) * 0.6 + ihN( vIhP * uIhPat.y * 2.7 + 3.3 ) * 0.4;
  ihSpot = uIhPat.x * smoothstep( 0.6, 0.76, sp );
  diffuseColor.rgb = mix( diffuseColor.rgb, diffuseColor.rgb * vec3( 0.3, 0.25, 0.2 ), ihSpot );
}
// r3b de-perfection: the per-vertex wear is broken up per pixel (blotchy polish, patchy grime, scuff clusters at
// ~3 cm and ~1 cm), so no worn zone is a clean, even gradient
float ihB = ihN( vIhP * 31.0 + 5.3 ) * 0.7 + ihN( vIhP * 87.0 + 1.7 ) * 0.3;
vec3 ihW = vIhWear * ( 0.35 + 1.3 * ihB );
// r5: hand polish / wax (z < 0) is an even sheen, not 3 cm blotches — on a broad satin top the blotchy roughness
// read as a grey mould film in the reflection (detail#20); grime, scuffs and dust keep the strong breakup
if ( vIhWear.z < 0.0 ) ihW.z = vIhWear.z * ( 0.85 + 0.3 * ihB );
// scuffs and dust (lighter AND rougher than the wood: x > 0, z > 0) are not a tint: shoe scuffs are clustered
// horizontal streaks, dust lies in patches with specks
{ float ihSc = clamp( min( vIhWear.x, vIhWear.z ) * 5.0, 0.0, 1.0 );
  float ihStk = smoothstep( 0.35, 0.8, ihN( vec3( vIhP.x * 45.0, vIhP.y * 320.0, vIhP.z * 45.0 ) ) ) * 0.8 + smoothstep( 0.55, 0.9, ihN( vIhP * 140.0 + 9.1 ) ) * 0.6;
  ihW *= mix( 1.0, 0.2 + 1.7 * ihStk, ihSc ); }
diffuseColor.rgb *= max( 1.0 + ihW.x, 0.05 ) * max( vec3( 1.0 ) + ihW.y * vec3( 0.06, -0.006, -0.11 ), vec3( 0.0 ) );
// r5 包浆: hand-polished zones (aWear.z < 0 without the scuff / dust signature) deepen to amber on species that patinate
float ihBao = clamp( -vIhWear.z * 2.2, 0.0, 1.0 ) * ( 0.6 + 0.8 * ihB );
diffuseColor.rgb *= mix( vec3( 1.0 ), uIhBao.rgb, clamp( ihBao, 0.0, 1.0 ) );
// r5 fine dust: a faint even film + sub-mm specks on up-facing tops only (no blotches), wiped clean where objects
// stand — a candlestick set back a little off its spot shows a crisp clean crescent
float ihDust = 0.0;
if ( uIhDust.x > 0.0 ) {
  float up = smoothstep( uIhDust.z, 1.0, normalize( vIhN ).y ) * step( uIhDust.y, vIhP.y );
  float clean = 1.0;
  for ( int i = 0; i < 6; i ++ ) {
    vec4 c = uIhClean[ i ];
    if ( c.z > 0.0 ) { vec2 e = ( vIhP.xz - c.xy ) / c.zw; clean = min( clean, smoothstep( 0.97, 1.04, length( e ) ) ); }
  }
  float film = 0.75 + 0.25 * ihN( vIhP * 7.0 + 3.7 );
  float fw = length( fwidth( vIhP ) );
  float spk = mix( 0.2, smoothstep( 0.7, 0.92, ihN( vIhP * 1400.0 ) ), 1.0 - smoothstep( 0.0004, 0.0012, fw ) );
  ihDust = uIhDust.x * up * clean * ( film + uIhDust.w * ( spk - 0.2 ) * 2.0 );
  diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.3, 0.29, 0.27 ), clamp( ihDust, 0.0, 1.0 ) );
}`)
      .replace('#include <metalnessmap_fragment>', `#include <metalnessmap_fragment>
#ifdef USE_ROUGHNESSMAP
metalnessFactor *= texelRoughness.b;
#endif`)
      .replace('#include <lights_physical_fragment>', `roughnessFactor = clamp( roughnessFactor * ( 1.0 + ihW.z ) * ( 1.0 + uIhPol.x * ihPol * 2.0 ) * ( 1.0 - uIhBao.w * clamp( ihBao, 0.0, 1.0 ) ) + 0.18 * ihScr + 0.35 * ihSpot + 2.5 * ihDust, 0.03, 1.0 );
metalnessFactor *= 1.0 - uIhPat.z * ihSpot;
#include <lights_physical_fragment>
#ifdef USE_CLEARCOAT
material.clearcoatRoughness = clamp( material.clearcoatRoughness * ( 1.0 + 0.8 * ihW.z ) * ( 1.0 + uIhPol.x * ihPol * 2.0 ) + 0.2 * ihScr, 0.02, 1.0 );
material.clearcoat *= clamp( 1.0 - 0.7 * ihW.z, 0.25, 1.8 ) * ( 1.0 - clamp( 4.0 * ihDust, 0.0, 0.8 ) );
#endif`);
  };
  m.customProgramCacheKey = function () { return (prevKey ? prevKey.call(this) : '') + '|ihU3d'; };
  return m;
}

// ==================================================================== art helpers
/** Gently rippled hanging scroll plane: top flat to the wall, bottom held off by the roller. */
function hangingScroll(mat, w, h, center, R, curl = 1, skew = 0.35) {
  const g = new THREE.PlaneGeometry(w, h, curl < 1 ? 6 : 20, curl < 1 ? 40 : 56);
  const p = g.attributes.position;
  const ph = R() * 10;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i);
    const v = (h / 2 - y) / h;                // 0 top .. 1 bottom
    const u = x / (w / 2);                     // -1 .. 1
    let z = 0.004 + 0.012 * v * v * curl;      // roller holds the bottom off the screen
    z += 0.004 * curl * (u * u) * (0.3 + v);   // edges curl forward a little
    z += 0.0012 * Math.sin(y * 22 + ph) * (0.5 + v) * curl;   // soft waves of the silk
    // r3b: never perfectly even — one bottom corner stands further off the wall than the other, and the mount
    // has a faint diagonal cockle from years of rolling and hanging in damp air
    z += 0.004 * skew * u * v * v + 0.0009 * Math.sin((x * 0.7 + y) * 9 + ph * 1.3) * v;
    p.setZ(i, z);
  }
  g.computeVertexNormals();
  const m = new THREE.Mesh(g, mat);
  m.position.copy(center);
  m.name = 'ih_scroll';
  return m;
}
/** 天杆 top bar with cord to a hook, 地杆 roller with knobs. */
function rodsFor(b, w, top, bottom, x, z, rr, knobKey) {
  b.add('zitan', cbox(w + 0.02, 0.018, 0.012, 0.004, 'x'), M(x, top + 0.004, z + 0.008));
  b.add('cord', rod([x - w * 0.42, top + 0.012, z + 0.008], [x, top + 0.1, z + 0.004], 0.0016, 5));
  b.add('cord', rod([x + w * 0.42, top + 0.012, z + 0.008], [x, top + 0.1, z + 0.004], 0.0016, 5));
  b.add('brass', new THREE.TorusGeometry(0.008, 0.002, 6, 12), M(x, top + 0.106, z + 0.004));
  b.add('zitan', rod([x - w / 2 - 0.006, bottom - 0.004, z + 0.016 + rr], [x + w / 2 + 0.006, bottom - 0.004, z + 0.016 + rr], rr, 14));
  for (const s of [-1, 1]) {
    const k = lathe([[0, 0], [rr * 1.35, 0], [rr * 1.5, 0.01], [rr * 1.3, 0.028], [rr * 0.9, 0.036], [0, 0.038]], 18);
    b.add(knobKey, k, M(x + s * (w / 2 + 0.004), bottom - 0.004, z + 0.016 + rr, 0, 0, -s * Math.PI / 2));
  }
}
/** 匾額: lacquer board with carved frame, tilted forward under the beam, iron straps. */
function buildPlaque(K, P, b) {
  const g = new THREE.Group(); g.name = 'ih_plaque';
  const [bw, bh] = P.size, fw = 0.075;
  // the board's edges and back are hidden by the moulded frame and the wall: a single face plane suffices
  K.plaqueFace = K.U(null, { map: P.map, roughnessMap: P.mr, metalnessMap: P.mr, normalMap: P.normal, normalScale: [1, 1], roughness: 1, metalness: 1, clearcoat: 0.12, clearcoatRoughness: 0.4 }, undefined, K.R3.lacquer);
  const board = new THREE.Mesh(new THREE.PlaneGeometry(bw + 0.01, bh + 0.01), K.plaqueFace);
  board.position.set(0, bh / 2 + fw, 0.02);
  g.add(board);
  // carved frame: mitred moulding profile around the board
  const prof = [[0, -0.035], [0, 0.022], [0.006, 0.03], [0.024, 0.036], [0.044, 0.034], [0.056, 0.026], [0.06, 0.03], [0.064, 0.034], [0.068, 0.03], [0.07, 0.02], [0.075, 0.02]];
  const frame = frameGeometry(bw + 2 * fw, bh + 2 * fw, prof);
  const fm = new THREE.Mesh(frame, K.plaqueFrame); fm.position.set(0, (bh + 2 * fw) / 2, 0.02);
  g.add(fm);
  const bead = frameGeometry(bw + 2 * 0.012, bh + 2 * 0.012, [[0, 0.0], [0.003, 0.008], [0.008, 0.01], [0.012, 0.004]]);
  const bm = new THREE.Mesh(bead, K.brass); bm.position.set(0, (bh + 2 * fw) / 2, 0.02);
  g.add(bm);
  // place: bottom edge just in front of the rear step tie, top tilted toward the visitor
  const tilt = 0.21;
  g.position.set(0, 3.24, SCREEN_FACE + 0.075);
  g.rotation.x = tilt;     // positive x-rotation tips the top toward +z (forward)
  // iron straps from the top corners back to the tie beam
  const topY = 3.24 + Math.cos(tilt) * (bh + 2 * fw), topZ = SCREEN_FACE + 0.075 + Math.sin(tilt) * (bh + 2 * fw);
  for (const sx of [-0.62, 0.62]) {
    b.add('iron', rod([sx, topY - 0.02, topZ + 0.005], [sx, topY + 0.06, SCREEN_FACE + 0.02], 0.005, 6));
    b.add('iron', rod([sx, 3.25, SCREEN_FACE + 0.07], [sx, 3.22, SCREEN_FACE + 0.0], 0.006, 6));
  }
  return g;
}
/** Mitred moulding frame (profile: [inwardDistance, height] pairs from the outer edge). Centred, faces +z. */
function frameGeometry(Wd, Ht, prof) {
  const pos = [], idx = [];
  const sides = [ // [start corner, direction along side, inward normal]
    [[-Wd / 2, -Ht / 2], [1, 0], [0, 1], Wd], [[Wd / 2, -Ht / 2], [0, 1], [-1, 0], Ht],
    [[Wd / 2, Ht / 2], [-1, 0], [0, -1], Wd], [[-Wd / 2, Ht / 2], [0, -1], [1, 0], Ht],
  ];
  for (const [c0, d, n, len] of sides) {
    const base = pos.length / 3;
    for (const [a, h] of prof) {
      // mitre: at inward distance a, the member spans from a to len - a along the side
      const s0 = a, s1 = len - a;
      pos.push(c0[0] + d[0] * s0 + n[0] * a, c0[1] + d[1] * s0 + n[1] * a, h);
      pos.push(c0[0] + d[0] * s1 + n[0] * a, c0[1] + d[1] * s1 + n[1] * a, h);
    }
    for (let i = 0; i < prof.length - 1; i++) { const a = base + i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  const uv = []; for (let i = 0; i < pos.length; i += 3) uv.push(pos[i] + pos[i + 1], pos[i + 2]);
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}
