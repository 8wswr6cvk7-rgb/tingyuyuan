// 叠石 — the instanced rock library (each entry = one geometry pair (near/far LOD) = two InstancedMesh draws).
// size = approximate native extents [x, y, z] in metres (instances are scaled ~0.5..1.6).
// res = cells across the largest dimension (surface-net resolution of the NEAR level; the far level is 1/2).
// cls: 'small' rocks never cast shadows (cheap, and their shadow is lost in the AO anyway).
export const LIBRARY = [
  // ---- 太湖石 vertical forms (峰): 瘦 漏 透 皱   (r6: worm tubes x0.6 everywhere: they read as evenly spaced round pits)
  { id: 'tPeakA', kind: 'taihu', cls: 'peak', spec: { seed: 11, form: 'peak', size: [0.85, 2.0, 0.55], res: 108, worm: 0.36, holes: 3 } },
  { id: 'tPeakB', kind: 'taihu', cls: 'peak', spec: { seed: 12, form: 'lean', size: [0.8, 1.6, 0.6], res: 90, worm: 0.33, holes: 2 } },
  { id: 'tPeakC', kind: 'taihu', cls: 'peak', spec: { seed: 17, form: 'peak', size: [0.75, 1.3, 0.6], res: 78, worm: 0.36, holes: 2, profile: [0.9, 0.7, 0.55, 0.75, 0.95, 0.8, 0.6] } },
  { id: 'tPeakD', kind: 'taihu', cls: 'peak', spec: { seed: 19, form: 'peak', size: [0.7, 2.4, 0.5], res: 126, worm: 0.39, holes: 3, profile: [0.7, 0.5, 0.42, 0.55, 0.72, 0.9, 0.85, 0.55] } },
  // ---- 太湖石 horizontal masses (r5: res x1.15, small rocks x1.25: path-side stones seen at arm's length)
  { id: 'tMoundA', kind: 'taihu', cls: 'mound', spec: { seed: 21, form: 'mound', size: [1.4, 0.75, 0.95], res: 90, worm: 0.27, holes: 2 } },
  { id: 'tMoundB', kind: 'taihu', cls: 'mound', spec: { seed: 24, form: 'mound', size: [1.2, 0.62, 0.85], res: 80, worm: 0.24, holes: 2 } },
  { id: 'tMoundC', kind: 'taihu', cls: 'mound', spec: { seed: 26, form: 'mound', size: [1.0, 0.85, 0.8], res: 72, worm: 0.3, holes: 2 } },
  { id: 'tMoundD', kind: 'taihu', cls: 'mound', spec: { seed: 28, form: 'mound', size: [1.7, 0.95, 1.15], res: 100, worm: 0.27, holes: 3 } },
  { id: 'tSlab', kind: 'taihu', cls: 'slab', spec: { seed: 31, form: 'slab', size: [1.7, 0.5, 0.9], res: 100, worm: 0.21, holes: 2 } },
  { id: 'tLedge', kind: 'taihu', cls: 'slab', spec: { seed: 35, form: 'ledge', size: [1.5, 0.48, 1.0], res: 90, worm: 0.18, holes: 1 } },
  // ---- small 湖石 (花台 rims, path edges, shore fill) — seen at arm's length, finest cells
  { id: 'tSmallA', kind: 'taihu', cls: 'small', spec: { seed: 41, form: 'small', size: [0.68, 0.5, 0.5], res: 64, worm: 0.15, holes: 0, blend: 0.09 } },
  { id: 'tSmallB', kind: 'taihu', cls: 'small', spec: { seed: 43, form: 'small', size: [0.72, 0.42, 0.48], res: 64, worm: 0.12, holes: 0, blend: 0.09 } },
  { id: 'tSmallC', kind: 'taihu', cls: 'small', spec: { seed: 47, form: 'small', size: [0.52, 0.58, 0.46], res: 56, worm: 0.18, holes: 1, blend: 0.09 } },
  { id: 'tCobble', kind: 'taihu', cls: 'small', spec: { seed: 53, form: 'small', size: [0.42, 0.3, 0.36], res: 42, worm: 0.09, holes: 0 } },
  // ---- 黄石: angular, bedded, cleft (r5: res x1.35 for crisp 1-2 cm arrises, planar fracture facets)
  { id: 'yBlockA', kind: 'yellow', cls: 'block', spec: { seed: 61, size: [1.2, 0.7, 0.85], res: 78 } },
  { id: 'yBlockB', kind: 'yellow', cls: 'block', spec: { seed: 64, size: [1.0, 0.9, 0.75], res: 68 } },
  { id: 'ySlabA', kind: 'yellow', cls: 'slab', spec: { seed: 67, size: [1.5, 0.42, 0.95], res: 92, layers: 2 } },
  { id: 'ySlabB', kind: 'yellow', cls: 'slab', spec: { seed: 69, size: [1.1, 0.38, 0.72], res: 70, layers: 2 } },
  { id: 'yTall', kind: 'yellow', cls: 'peak', spec: { seed: 71, size: [0.75, 1.3, 0.62], res: 80, cracks: 2 } },
  { id: 'ySmall', kind: 'yellow', cls: 'small', spec: { seed: 73, size: [0.6, 0.4, 0.5], res: 44 } },
  // ---- 石笋 stone shoots
  { id: 'sShootA', kind: 'shoot', cls: 'peak', spec: { seed: 81, height: 2.4, radius: 0.17, res: 150 } },
  { id: 'sShootB', kind: 'shoot', cls: 'peak', spec: { seed: 83, height: 1.55, radius: 0.13, res: 105 } },
  { id: 'sShootC', kind: 'shoot', cls: 'small', spec: { seed: 85, height: 0.85, radius: 0.1, res: 65 } },
];
