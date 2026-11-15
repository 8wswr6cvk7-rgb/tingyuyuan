// =============================================================================
//  cinecam/shots.js — the authored shot library of the 运镜 mode (r4). DATA ONLY.
// =============================================================================
//  A shot:
//    id            stable key (API / URL ?cine=<id>)
//    title, note   UI label (Chinese) and a one-line intent
//    duration      seconds (8..20)
//    time          hours (14 rainy afternoon, 18.6 dusk, 20.5 night) or null = keep the current time, or (r5)
//                  [[u, h], ...] = a time-lapse within the shot (evaluate() returns the keyed hour)
//    rain          0..1 or null = keep
//    transition    how the shot is entered in the 'play all' sequence: 'cut' | 'dissolve' (+ dissolve: s)
//    pos, look     control points [[x,y,z], ...] of the camera and target paths (r6: natural cubic spline, C2,
//                  centripetal knots; both traversed by arc length with the same eased progress)
//    ease          [rampIn, rampOut, holdIn?, holdOut?] fractions of the shot (raised-cosine velocity ramps; r6:
//                  rampIn + rampOut <= 1, optional locked-off holds before / after the move)
//    focal         mm, full-frame equivalent (horizontal), number or [[u, mm], ...] (u = t / duration)
//    fstop         f-number (T-stop) for the camera FX DOF, number or keyed
//    focus         'target' (distance to the look point along the view axis) | metres | [[u, m], ...] |
//                  'auto' (camera FX centre autofocus; not frame-exact)
//    handheld      drift amplitude factor (0 = locked-off; 1 = shoulder rig)
//  Coordinates: world metres (see src/layout.js); clearance verified with cinecam/verify.js
//  (shots/r4/cinecam/LOG.md; r5 re-authoring: shots/r5/cinecam/LOG.md — every shot opens on a subject, keeps
//  it whole in the 2.39 frame and moves with a motivated grammar: crane, walking dolly, arc, lateral truck, push).
export const SHOTS = [
  {
    // r5: opens on the 漏窗 lattice (the subject) and rises at once (ramp-in 1.2 s): no static plaster
    // r6: a 0.6 s locked-off beat on the lattice, then a FAST crane (1.5 m/s within 0.9 s) that clears the coping in
    // 0.9 s (a5-art#21: r5 lingered ~2 s on overlapping coping / roof planes) and a single smooth tilt-down (one
    // angular-speed peak, 8 deg/s at 4 s; r5 tilted up the wall then down over the garden = the 2.3 s 'speed jump' in
    // the client's film) onto the pavilion hill, the 留云亭 and the borrowed pagoda, settling over the pond (long
    // ramp-out). Focus pulls from the lattice (2.75 m) to the garden.
    id: 'establish', title: '越墙', note: '西院漏窗前稍驻即升，越过云墙，全园展开',
    duration: 15, time: 14, rain: 0.55, transition: 'dissolve', dissolve: 1.2,
    pos: [[-24.2, 1.55, 1.55], [-24.3, 4.9, 1.7], [-22.6, 9.3, 2.9], [-21.1, 11.0, 3.7]],
    look: [[-12.4, 2.3, 3.5], [-8.0, 5.0, 2.0], [-2.0, 0.6, 0.0], [1.5, 0.3, -1.5]],
    ease: [0.06, 0.94, 0.04, 0], focal: [[0, 35], [1, 30]], fstop: 5.6,
    focus: [[0, 2.75], [0.07, 2.9], [0.3, 14], [1, 22]], handheld: 0.25,
  },
  {
    // r5: eye 1.62 (lantern whole), walking dolly with a banana / column foreground, ends on the bridge maple,
    // 冠云 and the 留云亭 across the pond (the 目光转向池湾 payoff)
    id: 'corridor', title: '游廊', note: '沿曲廊步行，柱影掠过，目光转向池湾红枫',
    duration: 13, time: null, rain: null, transition: 'cut',
    pos: [[-18.0, 1.62, -7.7], [-17.95, 1.62, -6.2], [-17.8, 1.62, -5.0], [-17.6, 1.62, -4.0]],
    look: [[-17.6, 1.55, -2.0], [-16.2, 1.7, -1.5], [-12.4, 2.0, -0.6]],
    ease: [0.25, 0.4], focal: 32, fstop: 4, focus: 'target', handheld: 1.5,
  },
  {
    // r5: opens on the gate with 天洞有别 and its lantern whole, walks through the corridor and down to 1.45 m,
    // ends centred on the west court through the gate (罗汉松, 石笋, bamboo)
    id: 'moongate', title: '月洞', note: '自庭院穿廊而入，月洞门框住西院罗汉松与石笋',
    duration: 13, time: null, rain: null, transition: 'cut',
    pos: [[-15.6, 1.75, -3.7], [-17.6, 1.6, -3.95], [-19.4, 1.45, -4.2]],
    look: [[-21.5, 2.3, -4.0], [-22.6, 1.75, -4.0], [-25.0, 1.4, -3.0]],
    ease: [0.3, 0.4], focal: 35, fstop: 4, focus: 'target', handheld: 1.4,
  },
  {
    // r5: a lateral truck behind the bamboo strip (foreground parallax), the window emerges; focus leaf -> window
    id: 'leakwindow', title: '漏窗', note: '廊中横移，竹叶掠过，花窗渐出；焦点由竹叶移向窗棂',
    duration: 11, time: null, rain: null, transition: 'cut',
    pos: [[-18.25, 1.68, -8.2], [-18.2, 1.72, -9.3]],
    look: [[-21.5, 1.7, -9.0], [-21.5, 1.72, -9.95]],
    ease: [0.3, 0.4], focal: 40, fstop: 2.8, focus: [[0, 1.3], [0.35, 1.4], [0.8, 3.5], [1, 3.5]], handheld: 0.8,
  },
  {
    id: 'pondglide', title: '掠水', note: '贴水面低飞，临漪榭与倒影迎面',
    duration: 14, time: null, rain: null, transition: 'dissolve', dissolve: 1.0,
    pos: [[3.0, -0.2, 9.0], [0.0, -0.19, 8.3], [-3.0, -0.12, 7.25]],
    look: [[-12.0, 0.6, 5.2], [-15.5, 1.25, 4.4]],
    ease: [0.3, 0.35], focal: 30, fstop: 4, focus: 'target', handheld: 0.35,
  },
  {
    // r5 (new): a ~35 deg arc over the water's edge around 冠云; the stone slides off the door and reveals the hall
    // r6: 冠云 moved to [-4.5, -5.0] (r6_rockery): the arc now starts ON the door-stone sight line (az 36 deg, 7.2 m
    // from the stone: the stone covers the open door) and swings ~52 deg west to the r5 end, so the stone really
    // slides off the door (r5 path started with it already right of the door = no reveal)
    id: 'stonearc', title: '峰石', note: '绕冠云缓缓弧移，石后现出堂门与中堂',
    duration: 12, time: null, rain: null, transition: 'cut',
    pos: [[-0.27, 1.6, 0.83], [-3.15, 1.6, 2.68], [-6.9, 1.6, 3.1]],
    look: [[-6.4, 2.25, -9.0], [-7.0, 2.25, -9.0], [-7.6, 2.25, -9.0]],
    ease: [0.35, 0.4], focal: 28, fstop: 5.6, focus: 9.5, handheld: 0.4,
  },
  {
    // r5: stops 1.1 m earlier (both couplets and the 中堂 inside 2.39)
    id: 'hallpush', title: '入堂', note: '穿过敞开的隔扇门推入堂屋，落于中堂与对联',
    duration: 15, time: null, rain: null, transition: 'cut',
    pos: [[-7.85, 1.72, -2.9], [-7.95, 1.74, -6.0], [-8.0, 1.85, -8.6], [-8.0, 1.94, -10.0], [-8.0, 1.97, -10.9]],
    look: [[-8.0, 2.3, -15.3], [-8.0, 2.25, -15.3]],
    ease: [0.3, 0.42], focal: 35, fstop: 2.8, focus: 'target', handheld: 0.4,
  },
  {
    // r5: 10 s with a slow 0.4 m lateral slide (parallax of the brush rack against the pot)
    id: 'studydesk', title: '书案', note: '书案静物横移，焦点由诗笺移到笔筒',
    duration: 10, time: null, rain: null, transition: 'cut',
    pos: [[-2.45, 1.46, -10.95], [-2.7, 1.44, -10.62]],
    look: [[-4.0, 1.4, -10.1], [-4.05, 1.38, -9.95]],
    ease: [0.4, 0.4], focal: 60, fstop: 2, focus: [[0, 1.18], [0.3, 1.18], [0.72, 1.68], [1, 1.68]], handheld: 0.5,
  },
  {
    // r5: crane down + pan from the hall roof to the lit 临漪榭 while the light falls (time-lapse 17.8 -> 18.8 h)
    id: 'roofscape', title: '瓦脊', note: '暮色渐沉，镜头自堂屋屋脊降下，摇向灯火初上的水榭',
    duration: 16, time: [[0, 17.8], [1, 18.8]], rain: null, transition: 'dissolve', dissolve: 1.6,
    pos: [[4.5, 11.5, 9.0], [3.5, 9.6, 8.8], [2.5, 8.0, 8.5]],
    look: [[-9.0, 4.5, -11.0], [-13.0, 3.5, -5.0], [-15.0, 2.5, 0.0]],
    ease: [0.3, 0.35], focal: [[0, 45], [1, 40]], fstop: 5.6, focus: 'target', handheld: 0.3,
  },
  {
    // r6 (a5-art#21): the 'dark navy wipe' that covered ~1/4 of the frame for 3-5 s was the 白玉兰 trunk
    // ([-11.4, -5.6], 1.7 m in front of the r5 path), not 冠云. The truck now runs east of the magnolia (trunk >= 30 deg
    // outside the frame edge) across the 明间: west lantern -> the open door with 聽雨堂 and the 中堂 -> east lantern.
    id: 'nightlattice', title: '灯影', note: '夜，横移掠过透光的棂格窗与灯笼',
    duration: 14, time: 20.5, rain: null, transition: 'dissolve', dissolve: 1.6,
    pos: [[-10.4, 1.45, -3.9], [-9.0, 1.45, -3.95], [-7.6, 1.45, -4.0]],
    look: [[-9.0, 2.5, -9.7], [-7.55, 2.52, -9.7], [-6.1, 2.55, -9.7]],
    ease: [0.3, 0.3], focal: 35, fstop: 2.8, focus: 'target', handheld: 0.35,
  },
  {
    // r5: 45 mm from west of the east lantern (out of frame), the 聽雨 lantern and its tassel whole; the eave
    // drip curtain crosses at ~1.4 m: focus pulls from the near drips to the lantern
    id: 'eaverain', title: '檐雨', note: '夜雨沿檐成串滴落，焦点由近处雨帘移到「聽雨」灯笼',
    duration: 12, time: 20.5, rain: 0.8, transition: 'cut',
    pos: [[-5.95, 2.85, -6.35], [-5.35, 3.0, -6.55]],
    look: [[-9.56, 2.95, -8.65], [-9.56, 2.95, -8.65]],
    ease: [0.35, 0.4], focal: 45, fstop: 2, focus: [[0, 1.4], [0.3, 1.4], [0.75, 4.4], [1, 4.4]], handheld: 0.6,
  },
  // ---------------------------------------------------------------------------------------------------------------
  //  r8 TOUR shots (shots/r8/tour/LOG.md): the 入园游览 walk - one continuous clockwise route round the whole garden
  //  (south door -> south shore -> 曲桥 / 临漪榭 -> west court -> hall / study -> rear yard -> east garden / 听松 ->
  //  north shore -> hill / 留云亭 at dusk -> down to the south shore -> night at the hall). The film shots above are
  //  NOT edited (the film sequence below still uses them as they are); the tour reuses six of them unchanged.
  //  Clearance: cinecam/verify.js incl. the true leaves (r8): every shot >= 0.12 m, no crossings.
  // ---------------------------------------------------------------------------------------------------------------
  {
    // r8 tour: 入园之抑: the closed garden door from inside, rain on the brick 门罩; a slow rise from the ring knockers to the plaque 涉趣 (园日涉以成趣) - the title card
    id: 't_gate', title: '涉趣', note: '园门内侧，门罩题「涉趣」',
    duration: 10, time: 14, rain: 0.45, transition: 'dissolve', dissolve: 1.2,
    pos: [[14, 1.25, 17.7], [14, 1.55, 17.2], [14, 1.85, 16.7]],
    look: [[14, 1.35, 21.8], [14, 2.3, 21.8], [14, 2.85, 21.8]],
    ease: [0.35, 0.5, 0.06, 0.04], focal: 40, fstop: 4, focus: 'target', handheld: 0.3,
  },
  {
    // r8 tour: walking north from the door past the hill foot (rocks + the stone steps we climb at the end): the rocks slide off and the pond opens west - 水榭, 听雨堂, 冠云 (first reveal)
    id: 't_enter', title: '入园', note: '沿石板路北行，山石在侧，池面向西打开',
    duration: 16, time: 14, rain: 0.45, transition: 'cut',
    pos: [[13.9, 1.6, 20.2], [14, 1.6, 17.8], [13.5, 1.62, 15.6], [12.4, 1.7, 14.3]],
    look: [[13.2, 1.8, 10], [11, 1.5, 8], [4, 1.3, 5], [-6, 1.2, 3]],
    ease: [0.25, 0.4], focal: 26, fstop: 4, focus: 'target', handheld: 1.3,
  },
  {
    // r8 tour: under the 朴树: stone table, stools and lantern; a truck west with a pull from the table to the water (水榭, maple, the borrowed pagoda on the skyline)
    id: 't_grove', title: '南园', note: '朴树荫下石桌，隔水见榭',
    duration: 12, time: 14, rain: 0.45, transition: 'cut',
    pos: [[7.4, 1.45, 20.45], [5.8, 1.5, 20.95]],
    look: [[2.6, 0.85, 18.6], [1.4, 1.1, 14.6]],
    ease: [0.35, 0.4], focal: 32, fstop: 4, focus: [[0, 5.2], [0.4, 5.2], [0.85, 13], [1, 13]], handheld: 0.6,
  },
  {
    // r8 tour: walking west on the ice-crack path: the 枫杨 trunk slides off, the 水榭 ahead with the pagoda behind it (借景)
    id: 't_sshore', title: '南岸', note: '冰裂纹路西行，枫杨临水，远处借塔',
    duration: 13, time: 14, rain: 0.5, transition: 'cut',
    pos: [[3.2, 1.6, 13.55], [0, 1.6, 13.55], [-3.2, 1.6, 13.25]],
    look: [[-8, 1.7, 9.5], [-12, 1.8, 6.8], [-15.5, 1.9, 4.6]],
    ease: [0.25, 0.35], focal: 28, fstop: 4, focus: 'target', handheld: 1.4,
  },
  {
    // r8 tour: low on the zigzag bridge, walking north: maple, 冠云 and the open hall door ahead (the hall is where the walk leads later)
    id: 't_bridge', title: '曲桥', note: '低身走曲桥，红枫与堂屋迎面',
    duration: 12, time: 14, rain: 0.5, transition: 'cut',
    pos: [[-11.2, 1.35, 9.3], [-11.15, 1.35, 7.7], [-10.2, 1.35, 6.35]],
    look: [[-10.4, 1.6, 1], [-9.4, 1.9, -6], [-10, 1.9, -9]],
    ease: [0.25, 0.4], focal: 26, fstop: 4, focus: 'target', handheld: 1.3,
  },
  {
    // r8 tour: inside the 临漪榭: columns, 挂落 and lanterns frame the hill and the 留云亭 across the pond (对景: the goal of the walk)
    id: 't_wpview', title: '临漪榭', note: '榭中向东，柱与挂落框住隔池的假山与留云亭',
    duration: 13, time: 14, rain: 0.5, transition: 'cut',
    pos: [[-17.8, 1.6, 4.15], [-17, 1.59, 4.18]],
    look: [[10, 3.6, 6.4], [10, 3.6, 6.4]],
    ease: [0.4, 0.45], focal: 30, fstop: 5.6, focus: 26, handheld: 0.35,
  },
  {
    // r8 tour: north along the corridor from the 水榭, a turn west through the moon gate (天洞有别) onto the 罗汉松 against the white wall
    id: 't_moongate', title: '月洞', note: '出水榭沿曲廊北行，转身穿过月洞门',
    duration: 15, time: 14, rain: 0.55, transition: 'cut',
    pos: [[-17.25, 1.7, -1], [-17.5, 1.66, -3.3], [-18.4, 1.55, -4.1], [-19.4, 1.45, -4.2]],
    look: [[-20.5, 2, -5], [-21.5, 2.1, -4.2], [-22.6, 1.75, -4], [-25, 1, -2.2]],
    ease: [0.25, 0.4], focal: 32, fstop: 4, focus: 'target', handheld: 1.3,
  },
  {
    // r8 tour: the west court: old plum, 石笋, the bamboo strip; the walk turns along the cloud wall
    id: 't_westcourt', title: '西院', note: '院中老梅、石笋与竹，转见圆形漏窗',
    duration: 13, time: 14, rain: 0.55, transition: 'cut',
    pos: [[-22.7, 1.55, -5.4], [-23.3, 1.58, -6.9], [-23.6, 1.6, -8]],
    look: [[-25.4, 1.5, -12], [-24.8, 1.55, -12.4], [-24, 1.6, -12.8]],
    ease: [0.3, 0.45], focal: 30, fstop: 4, focus: 'target', handheld: 1.2,
  },
  {
    // r8 tour: outside the study's rear window: a 芭蕉 leaf in the rain, the propped 支摘窗 behind it; focus leaf -> window (雨打芭蕉)
    id: 't_banana', title: '芭蕉', note: '书房后窗外，雨打芭蕉',
    duration: 13, time: 14, rain: 0.75, transition: 'cut',
    pos: [[-5.1, 1.5, -20.1], [-5.5, 1.58, -20.35]],
    look: [[-3.75, 2.05, -17], [-3.8, 2.1, -16.95]],
    ease: [0.35, 0.4], focal: 35, fstop: 2.8, focus: [[0, 1.9], [0.35, 1.9], [0.8, 3.7], [1, 3.7]], handheld: 0.6,
  },
  {
    // r8 tour: through the east planting up to the 听松 half pavilion under the ivy wall (plaque, stele, lantern)
    id: 't_halfpav', title: '听松', note: '穿过东园花木，走向爬山虎墙下的听松半亭',
    duration: 12, time: 14, rain: 0.55, transition: 'cut',
    pos: [[5.8, 1.6, -11.6], [6.6, 1.6, -13.6], [7.35, 1.6, -15.3]],
    look: [[9, 2.1, -20.6], [9, 2.2, -20.8], [9, 2.35, -20.9]],
    ease: [0.25, 0.45], focal: 30, fstop: 4, focus: 'target', handheld: 1.3,
  },
  {
    // r8 tour: low over the water through the lotus: the willow draped over the north shore, the cliff maple and rocks
    id: 't_willow', title: '垂柳', note: '贴水穿过荷叶，垂柳拂水，红枫倚石',
    duration: 13, time: 14, rain: 0.5, transition: 'cut',
    pos: [[0.4, 0.25, 8], [2.3, 0.18, 5.9]],
    look: [[9.8, 1.9, -4], [10, 1.8, -4.3]],
    ease: [0.35, 0.4], focal: 28, fstop: 4, focus: 'target', handheld: 0.35,
  },
  {
    // r8 tour: over the flat bridge and up the hill steps: rocks, the black pine arc, the 留云亭 above, nearer at every step
    id: 't_climb', title: '登山', note: '过平桥，循石级上山，山亭渐近',
    duration: 16, time: 14, rain: 0.45, transition: 'cut',
    pos: [[11.9, 1.65, -7.5], [13.4, 1.7, -5.9], [14.7, 1.75, -3.9], [15.5, 2.9, -1], [15.95, 3.4, 0.9]],
    look: [[16.2, 3.4, 1], [16.8, 3.8, 2.5], [17.8, 5.4, 7], [18, 5.9, 8], [18, 6.3, 8]],
    ease: [0.25, 0.45], focal: 28, fstop: 4, focus: 'target', handheld: 1.2,
  },
  {
    // r8 tour: in the 留云亭 at the WNW rail (columns out of frame): a slow pan south shore -> pond -> 水榭 -> 听雨堂 while dusk falls (time-lapse 17.8 -> 18.8 h, lamps light)
    id: 't_summit', title: '留云亭', note: '亭中凭栏，全园尽收；暮色渐起，灯火初上',
    duration: 18, time: [[0, 17.8], [1, 18.8]], rain: 0.4, transition: 'dissolve', dissolve: 1.6,
    pos: [[16.85, 6.1, 7.25], [16.75, 6.1, 6.95]],
    look: [[-13.13, 1, 8.3], [-11.99, 1, -1.02], [-7.52, 1.2, -10.68]],
    ease: [0.3, 0.4], focal: 28, fstop: 5.6, focus: 'target', handheld: 0.3,
  },
  {
    // r8 tour: down the south-west steps at dusk: the lit 水榭 and hall in the pond - the place of the first reveal, now at blue hour
    id: 't_descend', title: '暮归', note: '循石级下山，水榭灯火映入池中',
    duration: 15, time: [[0, 18.8], [1, 19.3]], rain: 0.45, transition: 'cut',
    pos: [[14.3, 4.3, 13.3], [13.5, 3.1, 13.95], [12.5, 2, 14.15]],
    look: [[2, 0.8, 6], [-3, 1, 5], [-8, 1.4, 3.5]],
    ease: [0.3, 0.45], focal: 28, fstop: 4, focus: 'target', handheld: 0.9,
  },
  {
    // r8 tour: night: a slow pull-back and rise from the lit hall in the rain, 冠云 framing the door - leaving the garden
    id: 't_farewell', title: '夜别', note: '夜雨中自堂前缓缓后退升起，峰石、灯火映水',
    duration: 16, time: 20.5, rain: 0.6, transition: 'cut',
    pos: [[-5.9, 2.2, 0.6], [-5.5, 3.3, 3.6], [-4.8, 4.7, 6.8]],
    look: [[-8, 2.4, -12.5], [-8, 2.4, -12.5], [-8.2, 2, -11.5]],
    ease: [0.35, 0.5], focal: 28, fstop: 4, focus: 'target', handheld: 0.3,
  },
];

/**
 * r8: the 'play all' orders (ids; loop). 'tour' = 入园游览 (the default: 运镜 panel, the single-file 入园游览 card, 视频);
 * 'film' = the r4-r7 film sequence (tools/film/film.mjs loads its pages with ?cineset=film). URL: ?cineset=film|tour.
 */
export const SEQUENCES = {
  tour: ['t_gate', 't_enter', 't_grove', 't_sshore', 't_bridge', 't_wpview', 't_moongate', 't_westcourt', 'establish', 'stonearc',
    'hallpush', 'studydesk', 't_banana', 't_halfpav', 't_willow', 't_climb', 't_summit', 't_descend', 'nightlattice', 'eaverain', 't_farewell'],
  film: ['establish', 'corridor', 'moongate', 'leakwindow', 'pondglide', 'stonearc', 'hallpush', 'studydesk', 'roofscape', 'nightlattice', 'eaverain'],
};
export const DEFAULT_SEQUENCE = 'tour';
/** the film order (the r4-r7 export name, kept for older tools) */
export const SEQUENCE = SEQUENCES.film;
