// =============================================================================
//  MASTER SITE PLAN  —  「听雨园」 a Jiangnan scholar's garden (Song–Ming idiom)
// =============================================================================
//  THIS FILE IS THE SHARED CONTRACT. Every module reads positions/sizes from here
//  so that buildings, water, rocks, paths and plants fit together.
//  Do NOT edit it from a feature module. If you need a change, report it.
//
//  Units: metres.  Axes: +Y up, +X east, +Z south (north = -Z).
//  Ground datum: y = 0 is garden paving / soil level.  Pond water at WATER_Y.
//  Plan sketch (north up):
//
//   z=-22 ════════════════ north boundary wall ═══════[半亭]════════════════
//         ║west court ║  [bamboo / rear yard]                  [bamboo NE]  ║
//         ║  (bamboo, ║  ┌──────── 听雨堂 3-bay hall ───┐   桂花            ║
//         ║  plum,    ║  │ 卧房 │   堂屋   │ 书房      │        (path)    ║
//         ║  石笋)    ║  └──────front porch───────────┘                   ║
//         ║  ( ) moon ║ 游廊  courtyard 花街铺地  峰石  芭蕉     willow    ║
//         ║  gate     ║  │ ~~~~~~~~~~~~~ pond ~~~~~~~~~~~~~~~~~~~ ~inlet~  ║
//         ║           ║ 水榭~~~ ╲曲桥╱ ~~~~~~ lotus ~~~~~~~  cliff ╱ hill    ║
//         ║═══════════╝   ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~    ╱ 留云亭    ║
//         ║   香樟        south path ............................  pine      ║
//   z=+22 ════════════════ south boundary wall ════════════[door]═══════════
//        x=-28                                                         x=+28
// =============================================================================

import {
  smoothstep, clamp, lerp, noise, pointInPolygon, distToPolyline, distToPolygonEdge,
  signedDistPolygon, smoothPolyline,
} from './core/util.js';

export const GARDEN = { minX: -28, maxX: 28, minZ: -22, maxZ: 22 };
export const WATER_Y = -0.55;          // pond water surface
export const POND_BOTTOM_Y = -1.55;    // deepest pond floor
export const WORLD_EXTENT = 260;       // terrain/neighbourhood extends to ±this (fades into fog)

// ----------------------------------------------------------------------------- POND
// Control polygon (counter-clockwise-ish). Use POND (smoothed) for everything.
export const POND_CTRL = [
  [-6.0, -3.0], [-2.0, -3.4], [2.0, -2.8], [6.0, -3.6], [9.0, -3.0],
  [11.5, -4.5], [13.5, -6.5], [15.5, -7.5], [17.1, -7.0], [16.5, -6.2], // NE inlet (water "source" hidden in the grotto)
  [14.2, -3.8], [12.6, -1.5], [12.0, 1.5], [12.8, 4.5], [11.6, 7.5],  // east shore = hill cliffs
  [9.5, 9.8], [6.0, 11.0], [2.0, 10.6], [-1.5, 11.6], [-5.0, 10.2],   // south shore
  [-8.0, 9.6], [-11.0, 8.6], [-14.0, 8.4], [-17.0, 7.2],              // west bay (under 水榭)
  [-17.2, 4.2], [-15.8, 1.0], [-13.0, 0.8], [-10.5, 1.5], [-9.0, -0.5], [-8.0, -2.2],
];
/** Smoothed shoreline polygon (closed, ~170 pts). The water edge. */
export const POND = smoothPolyline(POND_CTRL, 6, true);

/** Lotus bed, water-lily patch, reed/iris edges (polygons in the pond). */
export const AQUATIC = {
  lotus: [[4.0, 3.0], [9.6, 2.2], [11.0, 5.6], [8.4, 8.6], [4.6, 7.6]],
  waterLily: [[-5.2, -1.9], [-1.4, -2.2], [-0.2, -0.2], [-3.6, 0.6], [-5.6, -0.6]],
  reeds: [ // shoreline stretches for 菖蒲/芦苇 (polylines along/inside the edge)
    [[11.8, -4.4], [13.4, -6.1], [15.2, -7.0]],
    [[-16.6, 6.6], [-14.2, 7.9], [-12.0, 8.1]],
    [[6.5, 10.3], [3.0, 10.1]],
  ],
  duckweed: [[[-16.6, 5.0], 1.4], [[14.8, -6.3], 0.9]], // [center, radius]
};

// ----------------------------------------------------------------------------- HILL (假山)
export const HILL = {
  center: [18.0, 8.0], top: 4.2, plateauR: 2.6, footR: 9.5,
  spur: { center: [15.5, -0.5], height: 1.3, radius: 4.6 },
};

// ----------------------------------------------------------------------------- MAIN HALL 听雨堂
// Three bays (明间 4.5 m + two 次间 3.6 m), 7 purlins (七檩), front open porch (廊)
// with 轩 ceiling, 彻上明造 interior. Faces SOUTH (+Z). Local coords: xr (east+),
// zr (south+), yr above finished floor. World = [center.x + xr, floorY + yr, center.z + zr].
export const HALL = {
  name: '听雨堂',
  center: [-8.0, -12.5],
  floorY: 0.45,                                // finished floor (platform top), world Y
  colX: [-5.85, -2.25, 2.25, 5.85],            // transverse frame lines 缝 (gable, interior, interior, gable)
  rowZ: { frontEave: 4.2, frontStep: 2.8, rearStep: -2.8, rearEave: -4.2 },
  gableColZ: [4.2, 2.8, 1.4, 0, -1.4, -2.8, -4.2],  // 穿斗 gable frames: a column under every purlin
  // Purlins 桁 (centre heights above floor). Mirrored front/back. 提栈 pitch steepens to ridge.
  purlins: [
    { z: 4.2, y: 3.55, name: '廊桁' }, { z: 2.8, y: 4.18, name: '步桁' },
    { z: 1.4, y: 4.95, name: '金桁' }, { z: 0.0, y: 5.93, name: '脊桁' },
    { z: -1.4, y: 4.95, name: '金桁' }, { z: -2.8, y: 4.18, name: '步桁' },
    { z: -4.2, y: 3.55, name: '廊桁' },
  ],
  purlinDiameter: 0.24,
  colDiameter: { eave: 0.26, step: 0.30, gable: 0.26 },
  eave: { overhang: 1.1, edgeZ: 5.3, edgeY: 3.29 },   // eave drip edge (滴水 tips) at zr=±5.3, yr≈3.29 (as built)
  // Tie beams 枋 (y ranges above floor)
  ties: {
    frontEaveFang: [3.05, 3.33],   // between front eave columns (zr=4.2); 挂落 hangs below it
    stepFang: [3.62, 3.92],        // between step columns (zr=±2.8); joinery head at 3.62
    rearEaveFang: [3.05, 3.33],
  },
  bigBeam: { bottom: 3.58, top: 4.06 },   // 四界大梁 at xr=±2.25 spanning zr -2.8..2.8 (Song 月梁 camber ok)
  gable: { thickness: 0.38, style: '观音兜' },  // gable walls centred on xr=±5.85, full depth
  rearWall: { zr: -4.2, thickness: 0.32 },
  platform: { minXr: -6.45, maxXr: 6.45, minZr: -4.9, maxZr: 5.2 },   // top at floorY
  frontSteps: { xr: [-1.5, 1.5], fromZr: 5.2, toZr: 6.1, count: 3 },  // 踏跺 down to courtyard (y 0)
  rearSteps: { xr: [-0.8, 0.8], fromZr: -4.9, toZr: -5.5, count: 2 },
  // Openings (relative). Joinery (hall_joinery) fills these; frame/walls (hall_frame) leave them open.
  openings: {
    frontDoors: { zr: 2.8, xr: [-2.25, 2.25], leaves: 6, openLeaves: [2, 3], headY: 3.0 }, // 长窗; centre pair open (clear xr -0.72..0.72)
    frontWindows: { zr: 2.8, bays: [[-5.85, -2.25], [2.25, 5.85]], sillY: 0.55, headY: 3.0, leaves: 4 }, // 槛墙 + 半窗
    transomY: [3.0, 3.62],                          // 横风窗 above doors/windows up to step-tie
    studyScreen: { xr: 2.25, zr: [-2.8, 2.8], openZr: [0.1, 2.3], openHeadY: 2.4 }, // 落地罩 opening into 书房
    bedroomScreen: { xr: -2.25, zr: [-2.8, 2.8], doorZr: [0.4, 1.6], doorHeadY: 2.7 }, // 纱槅 with operable pair
    screenDoors: { zr: -2.8, xr: [-2.25, 2.25], leaves: 6, headY: 3.0 },     // 屏门 behind 条案 (closed)
    rearPartitionDoor: { xr: 2.25, zr: [-4.0, -3.05], headY: 2.3 },        // 书房 -> rear passage
    rearDoor: { zr: -4.2, xr: [-0.6, 0.6], headY: 2.3 },                    // rear passage -> rear yard
    rearWindows: { zr: -4.2, centersXr: [-4.05, 4.05], width: 1.5, sillY: 0.95, headY: 2.35 },
    gablePorchDoors: { xr: [-5.85, 5.85], zr: [3.0, 4.0], headY: 2.4 },    // porch ends pass through gables
  },
  // Rooms (relative, inner usable extents)
  rooms: {
    hall:    { name: '堂屋', xr: [-2.1, 2.1],  zr: [-2.7, 2.7] },
    study:   { name: '书房', xr: [2.4, 5.80],  zr: [-4.12, 2.65] },   // gable inner face 5.83, rear wall face -4.15 (as built)
    bedroom: { name: '卧房', xr: [-5.80, -2.4], zr: [-4.12, 2.65] },
    rearPassage: { name: '后廊', xr: [-2.1, 2.1], zr: [-4.12, -2.95] },
    porch:   { name: '前廊', xr: [-5.66, 5.66], zr: [2.95, 4.35] },
  },
  // Walk lanes that furniture MUST NOT block (relative rects xr0,xr1,zr0,zr1)
  keepClear: [
    [-0.75, 0.75, 1.0, 2.8],    // front door -> hall
    [-2.25, 2.25, 0.0, 2.0],    // cross lane bedroom door <-> study opening
    [2.4, 3.3, -4.0, 2.0],      // study west strip -> rear partition door
    [-2.1, 2.4, -4.0, -2.95],   // rear passage
    [-4.2, -2.4, 0.0, 2.0],     // bedroom entry
    [-5.6, 5.6, 2.95, 4.3],     // porch
  ],
};
export const hallToWorld = (xr, yr, zr) => [HALL.center[0] + xr, HALL.floorY + yr, HALL.center[1] + zr];

// ----------------------------------------------------------------------------- OTHER STRUCTURES
export const PAVILION = {   // 留云亭: hexagonal 攒尖 pavilion on the hill summit, upturned 水戗 corners
  name: '留云亭', center: [18.0, 8.0], groundY: 4.2, floorY: 4.5,
  sides: 6, columnRadius: 1.85, columnHeight: 2.75, entranceDir: [0, -1], // entrance faces north (stair arrives from north)
};
export const WATER_PAVILION = {  // 临漪榭: 卷棚歇山 waterside pavilion, east half on stone piers over the west bay
  name: '临漪榭', minX: -18.6, maxX: -13.4, minZ: 2.0, maxZ: 6.4, floorY: 0.35,
  faces: [1, 0], landEdgeX: -17.2,   // x < landEdgeX is on land
};
export const CORRIDOR = {   // 曲廊 from hall west porch-end (through gable door) to 水榭 north side
  name: '游廊', floorY: 0.30, width: 1.6, height: 2.4,   // height = post height above floor
  path: [[-14.05, -9.0], [-18.0, -9.0], [-18.0, -5.5], [-17.0, -3.0], [-17.3, 0.2], [-17.1, 2.0]], // ends centred on the 水榭 NW bay
  openings: [ // gaps in the side railing for crossings
    { at: [-18.3, -4.4], side: 'west', note: 'to moon gate' },
    { at: [-17.2, -3.4], side: 'east', note: 'to courtyard path' },
  ],
};
export const WALL_PAVILION = { // 半亭 attached to the north boundary wall, opens south
  name: '听松半亭', minX: 7.5, maxX: 10.5, minZ: -22, maxZ: -19.8, floorY: 0.3,
};
export const WALLS = {
  height: 4.0, thickness: 0.38,
  boundary: [[-28, -22], [28, -22], [28, 22], [-28, 22]],          // closed rectangle
  inner: { // 云墙 separating the west court; wavy coping between waveZ
    path: [[-21.5, -22], [-21.5, 9.0], [-22.4, 11.0], [-24.5, 12.2], [-28, 12.2]],
    height: 3.4, thickness: 0.38, waveZ: [-2.5, 9.0],
    moonGate: { center: [-21.5, -4.0], diameter: 2.2 },
    latticeWindows: [[-21.5, -15.0], [-21.5, -10.0], [-21.5, 2.0], [-21.5, 5.5]], // 漏窗 1.0x1.0, sill 1.2
  },
  eastLatticeWindows: [[28, -16.0], [28, -12.5], [28, -9.0]],
  southDoor: { center: [14.0, 22], width: 1.4, height: 2.4 },   // closed garden door with brick 门罩
};
export const BRIDGES = {
  zigzag: { name: '曲桥', deckY: -0.15, width: 1.1,   // low granite slab bridge dividing the west bay
    path: [[-11.2, 9.4], [-11.2, 7.4], [-9.8, 6.2], [-10.9, 3.8], [-10.4, 2.4], [-10.6, 0.6]] },
  inlet: { name: '平桥', deckY: 0.05, width: 1.2, path: [[13.0, -7.2], [14.9, -3.4]] }, // may shift ±0.5 m to land on banks
};

// ----------------------------------------------------------------------------- PAVING & PATHS
export const COURTYARD = { // 花街铺地 forecourt in front of the hall (flat, y=0)
  poly: [[-13.2, -6.4], [-2.8, -6.4], [-2.6, -4.8], [-4.0, -3.9], [-7.0, -3.9], [-10.0, -4.0], [-11.6, -4.1], [-13.2, -4.6]],
  apron: [-13.2, -2.8, -7.3, -6.4],      // [minX,maxX,minZ,maxZ] paved strip between platform face and courtyard (terrain)
  terrace: [[-8.2, -3.95], [-4.0, -3.9], [-2.6, -4.8], [-1.2, -4.6], [-1.0, -3.2], [-4.0, -3.0], [-8.2, -2.9]], // waterside granite terrace (terrain)
};
// type: slab=青石板/条石, pebble=花街铺地 pebble mosaic, icecrack=冰裂纹, stepping=汀步/步石, brick=青砖, steps=hill stone steps
export const PATHS = [
  { id: 'northShore', type: 'slab', width: 1.2, pts: [[-2.6, -4.9], [1.5, -5.0], [5.5, -5.6], [9.5, -6.2], [12.4, -7.2]] },
  { id: 'hillUp', type: 'steps', width: 1.1, pts: [[14.9, -3.4], [15.6, -1.0], [16.2, 1.6], [17.6, 3.6], [18.0, 5.4]] },
  { id: 'hillDown', type: 'steps', width: 1.0, pts: [[16.2, 9.8], [15.4, 12.4], [13.4, 14.0], [10.6, 13.6], [8.0, 12.6]] },
  { id: 'southShore', type: 'icecrack', width: 1.3, pts: [[8.0, 12.6], [4.5, 13.0], [1.0, 13.4], [-2.5, 13.4], [-6.0, 12.4], [-9.0, 11.0], [-11.3, 9.8]] },
  { id: 'bridgeNorth', type: 'stepping', width: 1.0, pts: [[-10.6, 0.6], [-10.8, -1.6], [-10.6, -3.9]] },
  { id: 'toWaterPavilion', type: 'slab', width: 1.1, pts: [[-11.3, 9.8], [-13.8, 10.4], [-16.6, 9.8], [-18.4, 8.0], [-18.2, 6.5]] },
  { id: 'toCorridor', type: 'pebble', width: 1.1, pts: [[-13.2, -4.4], [-16.6, -3.5]] },
  { id: 'toMoonGate', type: 'brick', width: 1.2, pts: [[-18.3, -4.4], [-21.5, -4.0]] },
  { id: 'westCourtA', type: 'icecrack', width: 1.0, pts: [[-21.5, -4.0], [-23.5, -5.2], [-25.0, -9.0], [-24.0, -14.0], [-25.5, -18.0]] },
  { id: 'westCourtB', type: 'stepping', width: 0.8, pts: [[-23.5, -5.2], [-24.5, 0.0], [-24.0, 5.0]] },
  { id: 'rearYard', type: 'stepping', width: 0.8, pts: [[-8.0, -18.0], [-8.0, -19.2], [-5.0, -20.0], [-1.0, -19.5]] },
  { id: 'toWallPavilion', type: 'icecrack', width: 1.0, pts: [[5.5, -5.6], [5.0, -10.0], [6.8, -14.0], [8.6, -17.6], [9.0, -19.6]] },
  { id: 'southGrove', type: 'stepping', width: 0.8, pts: [[1.0, 13.4], [0.2, 16.0], [2.0, 18.2]] },
  { id: 'toSouthDoor', type: 'slab', width: 1.1, pts: [[13.4, 14.0], [14.6, 17.5], [14.0, 21.4]] },
  { id: 'hallEast', type: 'brick', width: 1.0, pts: [[1.6, -5.0], [1.3, -8.4], [0.6, -11.4], [-0.6, -16.4], [-1.0, -19.5]] },
  { id: 'hallEastSteps', type: 'slab', width: 1.0, pts: [[-0.9, -9.0], [1.3, -8.6]] },   // from the hall's east porch-end steps
];

// ----------------------------------------------------------------------------- ROCKS (叠石)
export const ROCKS = {
  // standing feature stone 峰石 in the courtyard (off-axis), on a low pedestal
  featureStone: { pos: [-4.5, -5.0], height: 3.06, name: '冠云' },   // r6 (rockery, a5-arch#1): was [-5.2, -5.0] h 3.4 - 0.7 m east + 10 % lower: frames the lit 明间 door from hallFront instead of covering it, crown below the eave line
  planters: [ // 花台 raised planting beds edged with lake rocks (tree/shrub inside)
    { pos: [-11.4, -5.6], radius: 1.2, plant: 'magnolia', soilY: 0.5 },
    { pos: [-0.4, -7.0], radius: 1.0, plant: 'banana', soilY: 0.45 },
  ],
  stoneShoots: [[-24.0, -16.0], [-26.0, -6.0], [-22.6, -19.5]], // 石笋 among bamboo (west court)
  stoneTable: { pos: [2.6, 19.1], stools: 4 },
  accentGroups: [[12.0, -15.0], [20.5, -12.0], [4.0, -17.0], [21.5, -4.5]], // small rock + planting groups (NE quadrant)
  cliffZone: [[11.0, -2.5], [14.6, -3.0], [14.6, 10.5], [10.0, 10.8], [10.8, 6.0], [11.4, 1.0]], // pond-side cliffs of the hill
  inletRocks: [[14.2, -9.2], [18.0, -8.6], [18.0, -4.6], [15.6, -4.2]],                       // hide the NE inlet "source"
};

// ----------------------------------------------------------------------------- PLANTING
// Specimens are anchors for composition (trees module places these, plus fill).
// lean: [dx,dz] direction the tree leans/reaches (for waterside trees), height in m.
export const SPECIMENS = [
  { sp: 'willow',      pos: [9.6, -4.4],   height: 8.0, lean: [-0.5, 0.6], note: 'weeping willow over water by the inlet' },
  { sp: 'maple',       pos: [13.6, 0.4],   height: 5.0, lean: [-0.6, 0.2], note: 'red 鸡爪槭 at cliff foot, reflected in pond' },
  { sp: 'maple',       pos: [15.2, 10.8],  height: 4.5, note: 'below pavilion' },
  { sp: 'maple',       pos: [-12.4, -1.6], height: 4.2, lean: [0.3, 0.6], note: 'by the bridge, reflected' },
  { sp: 'pine',        pos: [20.6, 6.0],   height: 7.0, note: '黑松 beside the pavilion' },
  { sp: 'pine',        pos: [13.4, 5.6],   height: 4.5, lean: [-0.9, 0.1], note: 'cliff pine growing out of the cliff face, leaning over water' },
  { sp: 'magnolia',    pos: [-11.4, -5.6], height: 6.5, baseY: 0.5, note: '白玉兰 in courtyard rock planter (soil top y=0.5)' },
  { sp: 'osmanthus',   pos: [2.4, -11.0],  height: 4.5, note: '桂花 east of hall' },
  { sp: 'osmanthus',   pos: [-16.0, -11.5],height: 4.0, note: '桂花 between hall and corridor' },
  { sp: 'plum',        pos: [-25.6, -11.0],height: 3.8, note: 'old gnarled 梅 in west court' },
  { sp: 'plum',        pos: [-19.6, 11.0], height: 3.5, note: '梅 near water pavilion' },
  { sp: 'crapemyrtle', pos: [3.4, -7.4],   height: 4.0, note: '紫薇 smooth twisting trunk' },
  { sp: 'hackberry',   pos: [5.8, 17.2],   height: 12.0, note: '朴树 big shade tree, south' },
  { sp: 'hackberry',   pos: [23.5, -9.5],  height: 11.0, note: '朴树 NE' },
  { sp: 'ginkgo',      pos: [-5.5, 17.8],  height: 13.0, note: '银杏' },
  { sp: 'camphor',     pos: [-14.5, 15.5], height: 11.0, note: '香樟 evergreen mass, SW' },
  { sp: 'wingnut',     pos: [-7.2, 14.4],  height: 9.0, lean: [0.2, -0.5], note: '枫杨 by south shore' },
  { sp: 'podocarpus',  pos: [-25.0, -2.0], height: 3.0, note: '罗汉松 small, west court' },
  { sp: 'crabapple',   pos: [7.6, -11.6],  height: 4.5, note: '西府海棠 NE quadrant, by the path to the half pavilion' },
  { sp: 'pomegranate', pos: [11.2, -14.8], height: 3.5, note: '石榴 NE quadrant' },
  { sp: 'loquat',      pos: [16.5, -13.0], height: 5.0, note: '枇杷 evergreen, big leathery leaves, NE' },
  { sp: 'wintersweet', pos: [3.0, -15.5],  height: 3.0, note: '蜡梅 multi-stem shrub-tree, NE' },
  { sp: 'banana',      pos: [-0.4, -7.0],  height: 3.2, baseY: 0.45, note: '芭蕉 clump in rock planter (soil top y=0.45), seen from study windows' },
  { sp: 'banana',      pos: [-3.6, -18.6], height: 3.4, note: '芭蕉 just outside the rear eave drip line, behind study rear window — 雨打芭蕉' },
  { sp: 'banana',      pos: [-20.0, -6.8], height: 3.0, note: '芭蕉 between corridor and wall' },
];
export const PLANT_ZONES = {
  bamboo: [ // polygons for bamboo groves (淡竹/紫竹/箬竹)
    [[-14.2, -21.6], [-1.2, -21.6], [-1.2, -20.3], [-6.0, -20.6], [-10.0, -20.3], [-14.2, -20.0]], // behind hall
    [[-27.6, -21.6], [-22.0, -21.6], [-22.0, -16.5], [-25.0, -15.5], [-27.6, -16.0]],            // west court N
    [[-27.6, 6.0], [-22.2, 6.5], [-22.2, 9.8], [-27.6, 11.6]],                                  // west court S
    [[19.0, -21.6], [27.6, -21.6], [27.6, -12.0], [22.0, -13.5], [19.5, -17.0]],                 // NE corner
    [[-21.1, -8.8], [-19.1, -8.8], [-19.1, -5.2], [-21.1, -5.2]],                                 // strip west of corridor
    [[11.5, -21.6], [17.0, -21.6], [16.0, -17.5], [12.0, -18.5]],                                 // beside wall pavilion
  ],
  shrubBeds: [ // 南天竹, 杜鹃, 蜡梅, 十大功劳, 箬竹 etc. (loose, natural massing)
    [[10.6, -9.0], [14.0, -9.6], [13.0, -12.8], [10.0, -12.0]],
    [[16.5, 13.5], [21.5, 13.0], [22.5, 17.5], [17.0, 18.5]],
    [[-26.5, -9.0], [-22.5, -8.5], [-22.5, -2.5], [-26.5, -3.5]],
    [[-9.0, 15.0], [-3.0, 16.0], [-4.0, 20.5], [-10.0, 20.0]],
    [[20.0, -4.0], [26.5, -5.0], [26.5, 1.5], [21.0, 0.5]],
    [[18.5, -15.5], [26.8, -15.5], [26.8, -5.5], [20.0, -6.0], [18.5, -9.0]],   // NE quadrant (was bare)
    [[2.5, -17.5], [7.0, -18.5], [6.2, -12.5], [2.5, -12.5]],
    [[9.5, -18.0], [13.0, -17.0], [13.5, -11.0], [9.0, -11.5]],
    [[1.5, -11.5], [4.5, -11.0], [4.5, -8.0], [2.6, -8.6]],
  ],
  vines: [ // walls / rocks to be climbed (polylines along wall faces or rock centres)
    { kind: 'boston_ivy', on: 'wall', pts: [[5.0, -21.8], [15.0, -21.8]] },
    { kind: 'boston_ivy', on: 'wall', pts: [[-21.3, -14.0], [-21.3, -8.0]] },
    { kind: 'wisteria', on: 'rock', pts: [[15.6, -5.8]] },
    { kind: 'creeping_fig', on: 'rock', pts: [[13.0, 2.8], [12.6, 7.0]] },
  ],
};

// ----------------------------------------------------------------------------- VIEWPOINTS
// mode 'orbit' = model view; 'fp' = first-person (pos is the EYE position).
export const POIS = {
  overview:     { mode: 'orbit', label: '全园', pos: [22, 27, 30], look: [-1.0, 0.0, -3.0] },   // r3: higher/further: 留云亭 whole in frame, smaller near crowns
  courtyard:    { mode: 'fp', label: '庭院', pos: [-6.2, 1.6, -4.6], look: [-8.0, 2.4, -12.5] },
  hall:         { mode: 'fp', label: '堂屋', pos: [-8.0, 2.05, -9.9], look: [-8.0, 1.6, -15.3] },
  study:        { mode: 'fp', label: '书房', pos: [-4.6, 2.03, -10.7], look: [-2.6, 1.2, -14.8] },
  bedroom:      { mode: 'fp', label: '卧房', pos: [-11.3, 2.03, -11.0], look: [-13.0, 1.2, -15.6] },  // r3: clear of the swung 纱槅 leaves
  rearYard:     { mode: 'fp', label: '后院', pos: [-6.6, 1.6, -20.1], look: [-2.6, 1.8, -17.6] },
  corridor:     { mode: 'fp', label: '游廊', pos: [-18.0, 1.9, -7.6], look: [-17.4, 1.6, 0.0] },
  waterPavilion:{ mode: 'fp', label: '水榭', pos: [-16.4, 1.95, 4.2], look: [-3.0, 1.0, 4.8] },
  bridge:       { mode: 'fp', label: '曲桥', pos: [-10.62, 1.43, 3.1], look: [3.0, 1.2, 2.0] },
  pavilion:     { mode: 'fp', label: '留云亭', pos: [17.3, 6.08, 7.75], look: [-6.0, 1.0, -9.0] },   // r5: cols[4]/cols[5] ~45° off-axis (r3 eye had cols[5] 1 m away, 14° right of centre)
  moonGate:     { mode: 'fp', label: '月洞门', pos: [-19.0, 1.6, -4.3], look: [-25.0, 1.6, -4.6] },
  wallPavilion: { mode: 'fp', label: '半亭', pos: [9.0, 1.74, -19.4], look: [4.0, 1.4, -6.0] },   // r3: ground just outside the floor
};
/** Extra camera presets for screenshot checks (orbit-style, not shown in UI). */
export const SHOT_VIEWS = {
  overview:      { pos: [22, 27, 30], look: [-1.0, 0.0, -3.0] },
  overviewR2:    { pos: [16, 20, 23], look: [-3.5, 0.3, -3.5] },   // round-2 overview (A/B, fx camera key reference)
  overviewHigh:  { pos: [22, 32, 32], look: [-2, 0, -2] },
  overviewEast:  { pos: [30, 24, 14], look: [-4, 0, -2] },
  top:           { pos: [0.5, 75, 2], look: [0, 0, 0] },
  hallFront:     { pos: [-5.0, 3.2, 1.5], look: [-8.0, 2.6, -12.5] },   // r3: kept (1.2 m east put 冠云 IN FRONT of the open door; here it frames it)
  hallFrontClose:{ pos: [-7.0, 2.2, -5.2], look: [-8.0, 2.6, -11.0] },
  hallInterior:  { pos: [-8.0, 2.05, -9.9], look: [-8.0, 1.8, -15.3] },
  hallRoofSide:  { pos: [6.0, 7.5, -6.0], look: [-8.0, 4.0, -12.5] },
  hallRear:      { pos: [-3.0, 3.5, -21.0], look: [-8.0, 2.5, -14.0] },
  study:         { pos: [-4.6, 2.03, -10.7], look: [-2.6, 1.2, -14.8] },
  studyDesk:     { pos: [-3.7, 1.9, -11.4], look: [-3.8, 1.0, -9.3] },
  ceilingUp:     { pos: [-8.0, 1.7, -10.4], look: [-8.0, 5.5, -12.0] },
  porchUp:       { pos: [-6.0, 1.6, -9.0], look: [-6.4, 3.6, -8.7] },
  bedroomBed:    { pos: [-11.0, 1.7, -12.0], look: [-12.6, 1.0, -15.4] },
  bedroom:       { pos: [-11.3, 2.03, -11.0], look: [-13.0, 1.2, -15.6] },
  ceiling:       { pos: [-8.0, 1.8, -10.6], look: [-8.0, 6.0, -12.6] },
  pond:          { pos: [-2.0, 2.0, 12.5], look: [2.0, -0.2, 0.0] },
  bridge:        { pos: [-6.0, 2.8, 9.0], look: [-10.6, 0.0, 4.5] },
  waterPavilion: { pos: [-9.0, 3.5, 6.0], look: [-16.0, 1.5, 4.2] },
  hill:          { pos: [4.0, 7.0, 4.0], look: [17.0, 3.0, 6.0] },
  pavilion:      { pos: [12.5, 6.8, 2.5], look: [18.0, 5.6, 8.0] },
  corridor:      { pos: [-13.5, 2.6, -1.5], look: [-18.0, 1.4, -6.0] },
  westCourt:     { pos: [-19.5, 3.0, -1.0], look: [-24.5, 1.5, -10.0] },
  moonGate:      { pos: [-17.0, 1.7, -4.0], look: [-21.5, 1.6, -4.0] },
  rearYard:      { pos: [-1.0, 2.4, -20.5], look: [-8.0, 1.8, -17.0] },
  wallPavilion:  { pos: [5.0, 2.5, -13.0], look: [9.0, 1.8, -20.5] },
  southGrove:    { pos: [10.0, 3.0, 20.0], look: [0.0, 2.5, 14.0] },
  neCorner:      { pos: [10.0, 4.0, -6.0], look: [22.0, 2.0, -16.0] },
  willow:        { pos: [0.0, 0.9, 5.0], look: [10.0, 2.2, -4.2] },     // r5: 13 m back, 1.45 m over the water: whole willow draped over the inlet, its reflection, inlet rocks + maple behind (r4 view was a wall of strands)
};

// ----------------------------------------------------------------------------- TERRAIN
const FLAT_RECTS = [ // [minX, maxX, minZ, maxZ] areas forced to y=0 (buildings, forecourt)
  [HALL.center[0] - 7.2, HALL.center[0] + 7.2, HALL.center[1] - 6.0, HALL.center[1] + 6.4],
  [WATER_PAVILION.minX - 0.8, WATER_PAVILION.landEdgeX, WATER_PAVILION.minZ - 0.6, WATER_PAVILION.maxZ + 0.6],
  [WALL_PAVILION.minX - 1.0, WALL_PAVILION.maxX + 1.0, -22, WALL_PAVILION.maxZ + 1.0],
];
function flatMask(x, z) { // 1 = must be flat 0
  if (pointInPolygon(x, z, COURTYARD.poly)) return 1;
  for (const r of FLAT_RECTS) if (x >= r[0] && x <= r[1] && z >= r[2] && z <= r[3]) return 1;
  if (distToPolyline(x, z, CORRIDOR.path) < 1.4) return 1;
  return 0;
}
function hillHeight(x, z) {
  const d = Math.hypot(x - HILL.center[0], z - HILL.center[1]);
  let h = HILL.top * (1 - smoothstep(HILL.plateauR, HILL.footR, d));
  const ds = Math.hypot(x - HILL.spur.center[0], z - HILL.spur.center[1]);
  if (ds < HILL.spur.radius) { const t = 1 - (ds / HILL.spur.radius) ** 2; h = Math.max(h, HILL.spur.height * t * t); }
  const m = smoothstep(HILL.plateauR + 0.3, HILL.plateauR + 1.6, d) * (1 - smoothstep(HILL.footR - 1.0, HILL.footR + 0.5, d));
  h += m * 0.45 * noise.fbm2(x * 0.17 + 3.1, z * 0.17 - 1.7, 3);
  return Math.max(h, 0);
}
/**
 * Authoritative natural ground height (soil / paving datum) at (x,z).
 * Inside the pond this returns the pond floor. Built paving sits on top (+0..0.05).
 */
export function groundHeight(x, z) {
  const sd = signedDistPolygon(x, z, POND);
  if (sd < 0) { // pond floor
    const d = -sd;
    return -0.30 - 0.5 * smoothstep(0, 0.35, d) - 0.75 * smoothstep(0.2, 2.4, d);
  }
  if (flatMask(x, z)) return 0;
  const outside = x < GARDEN.minX || x > GARDEN.maxX || z < GARDEN.minZ || z > GARDEN.maxZ;
  let base = outside ? 0 : hillHeight(x, z) + 0.08 * noise.fbm2(x * 0.13, z * 0.13, 3);
  if (!outside) base = Math.max(base, -0.02);
  if (sd < 1.6) base = lerp(-0.30, base, smoothstep(0, 1.6, sd)); // earthen bank down to the water edge
  return base;
}
/** True if (x,z) is open water. */
export const isInPond = (x, z) => pointInPolygon(x, z, POND);
/** Signed distance to shoreline (negative = in water). */
export const shoreDistance = (x, z) => signedDistPolygon(x, z, POND);

// ----------------------------------------------------------------------------- OCCUPANCY
const OCC_RECTS = [ // built footprints [minX,maxX,minZ,maxZ]
  [HALL.center[0] + HALL.platform.minXr, HALL.center[0] + HALL.platform.maxXr, HALL.center[1] + HALL.rearSteps.toZr, HALL.center[1] + HALL.frontSteps.toZr],
  [WATER_PAVILION.minX, WATER_PAVILION.maxX, WATER_PAVILION.minZ, WATER_PAVILION.maxZ],
  [WALL_PAVILION.minX, WALL_PAVILION.maxX, WALL_PAVILION.minZ, WALL_PAVILION.maxZ],
  [-1.65, -0.85, -9.70, -8.30],          // hall east porch-end steps
  COURTYARD.apron,
];
/**
 * Is a disc of radius r at (x,z) free of buildings, corridor, walls, paths, bridges,
 * courtyard paving and (unless opts.water) the pond?  Use it before placing plants/rocks.
 * opts: { water: allow in pond, paths: ignore paths, walls: ignore walls, margin: extra }
 */
export function isClear(x, z, r = 0, opts = {}) {
  const m = r + (opts.margin || 0);
  if (x < GARDEN.minX + 0.2 + m || x > GARDEN.maxX - 0.2 - m || z < GARDEN.minZ + 0.2 + m || z > GARDEN.maxZ - 0.2 - m) {
    if (!opts.walls) return false;
  }
  const sd = shoreDistance(x, z);
  if (!opts.water && sd < m) return false;
  if (opts.waterOnly && sd > -m) return false;
  for (const q of OCC_RECTS) if (x > q[0] - m && x < q[1] + m && z > q[2] - m && z < q[3] + m) return false;
  if (Math.hypot(x - PAVILION.center[0], z - PAVILION.center[1]) < PAVILION.columnRadius + 0.6 + m) return false;
  if (distToPolyline(x, z, CORRIDOR.path) < CORRIDOR.width / 2 + 0.25 + m) return false;
  if (!opts.paths && (pointInPolygon(x, z, COURTYARD.poly) || distToPolygonEdge(x, z, COURTYARD.poly) < m)) return false;
  if (!opts.paths && (pointInPolygon(x, z, COURTYARD.terrace) || distToPolygonEdge(x, z, COURTYARD.terrace) < m)) return false;
  if (!opts.paths) for (const p of PATHS) if (distToPolyline(x, z, p.pts) < p.width / 2 + 0.15 + m) return false;
  for (const b of Object.values(BRIDGES)) if (distToPolyline(x, z, b.path) < b.width / 2 + 0.2 + m) return false;
  if (!opts.walls) {
    if (distToPolyline(x, z, WALLS.inner.path) < WALLS.thickness / 2 + 0.2 + m) return false;
    if (Math.hypot(x - WALLS.inner.moonGate.center[0], z - WALLS.inner.moonGate.center[1]) < 1.6 + m) return false;
  }
  if (Math.hypot(x - ROCKS.featureStone.pos[0], z - ROCKS.featureStone.pos[1]) < 1.0 + m) return false;
  return true;
}
