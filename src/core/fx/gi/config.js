// GI configuration: voxel volumes (scene representation for probe ray tracing) and probe grids.
// Everything is derived from layout.js so the volumes follow the site plan.

/** Voxel volume: min corner (world), voxel size h, dims n = [nx, ny, nz], atlas tiling (tiles = Y layers). */
function vol(name, min, h, n) {
  const tx = Math.ceil(Math.sqrt(n[1] * n[2] / n[0])); // roughly square atlas
  const ty = Math.ceil(n[1] / tx);
  return { name, min, h, n, tx, ty, atlasW: tx * n[0], atlasH: ty * n[2], max: [min[0] + n[0] * h, min[1] + n[1] * h, min[2] + n[2] * h] };
}

/** Probe grid: origin (world, first probe), spacing, dims, plus runtime biases. */
function grid(name, origin, s, n, o = {}) {
  return {
    name, origin, s, n, count: n[0] * n[1] * n[2],
    nb: o.nb ?? 0.26 * s,     // normal bias (m)
    vb: o.vb ?? 0.12 * s,     // view bias (m)
    fade: o.fade ?? s,        // fade width at the grid boundary (m)
    maxD: o.maxD ?? 1.5 * s * Math.sqrt(3),   // visibility distance clamp (m)
    rays: 256,
  };
}

export function makeConfig(layout) {
  const H = layout.HALL;
  const cx = H.center[0], cz = H.center[1];
  // FINE: the hall incl. porch, eaves, steps and rear passage, 10 cm voxels
  const fine = vol('fine', [cx - 7.2, -0.2, cz - 6.5], 0.1, [144, 72, 135]);
  // COARSE: the whole garden up to the tree tops, 25 cm voxels
  const coarse = vol('coarse', [-32, -2.0, -26], 0.25, [256, 64, 208]);
  // place the two atlases in one texture (coarse below fine)
  fine.ax = 0; fine.ay = 0; coarse.ax = 0; coarse.ay = fine.atlasH;
  const atlasW = Math.max(fine.atlasW, coarse.atlasW), atlasH = fine.atlasH + coarse.atlasH;

  // Probe grids, in sampling priority (finest first; the garden grid is the fallback).
  // Hall: 0.5 m, planes placed so that no probe plane lies in the front facade (zr 2.8) or the partitions,
  // probes inside the gable / rear walls are rejected by their visibility data.
  const grids = [
    grid('hall', [cx - 7.0, -0.25, cz - 6.0], 0.5, [29, 15, 26]),
    grid('west', [-20.0, 0.25, -11.0], 1.0, [9, 5, 19]),           // corridor, moon gate, water pavilion
    grid('pavilion', [15.0, 4.75, 5.0], 1.0, [7, 4, 7]),          // 留云亭 on the hill
    grid('wallPav', [6.5, 0.5, -21.75], 1.0, [6, 4, 5]),          // 半亭
    grid('garden', [-32.0, -0.25, -26.0], 2.0, [33, 5, 27], { fade: 3.0 }),
  ];
  // Indoor mask of the interior exposure assist (fix 3): world AABBs (lo, hi) of the enclosed rooms. Only probes
  // inside one of them get the lift / deep assist; porch, rear yard under the eave, gable ends, pavilions,
  // corridor and the whole garden (rock cavities, canopies) keep the physical level. The hall's walled interior
  // as built: gable inner faces xr +-5.83, rear wall inner face zr -4.15, paper front facade zr 2.8 (hall-grid
  // probe planes at xr +-5.5 / +-6.0, zr -4.0 / -4.5 and 2.5 / 3.0 fall cleanly on either side).
  // r5 (arch#12): the rear passage 後廊 (between the 屏门 at zr -2.8 and the rear wall, xr +-2.25) is no longer in the
  // mask: lit only through the rear door, its probes see almost nothing (E ~0.002 at the passage ends) and no
  // exposure factor can lift that; the engine's rear-door daylight portal, which lights it in fx=none, is baked into
  // the probes instead (gi.js exteriorPortals: portals whose light falls outside the lifted rooms).
  const yLo = H.floorY - 0.3, yHi = H.floorY + 7.0;
  const indoor = [
    { lo: [cx - 5.83, yLo, cz - 2.8], hi: [cx + 5.83, yHi, cz + 2.8] },        // hall, study and bedroom (front of the 屏门 line)
    { lo: [cx + 2.25, yLo, cz - 4.15], hi: [cx + 5.83, yHi, cz - 2.8] },       // study, rear part
    { lo: [cx - 5.83, yLo, cz - 4.15], hi: [cx - 2.25, yHi, cz - 2.8] },       // bedroom, rear part
  ];
  // r6 (client: 'stepped notches at the column plinths'): SOLID volumes. The voxeliser rasterises thin shells, so a
  // probe buried in the hall's 台基 (hall-grid planes y -0.25 / 0.25, floor at 0.45) still saw the platform's inner
  // faces metres away and passed the 'short ray' test as valid - with black irradiance. The octant visibility
  // moments cannot hide it from a point a few cm above the floor (r ~ mean distance to the floor's underside), so
  // wherever the biased lookup point of a 鼓磴 / 磉石 foot dipped toward the floor next to such a probe the result
  // went dark, with hard edges where the octant switches (the probe's own planes). Probes inside these boxes are
  // invalid (the gathers skip them, the filterable volumes dilate over them). ?gisolid=0 restores the old set (A/B).
  const P0 = H.platform;
  const solid = P0 ? [
    { lo: [cx + P0.minXr, -50, cz + P0.minZr], hi: [cx + P0.maxXr, H.floorY - 0.05, cz + P0.maxZr] },   // hall platform 台基
  ] : [];
  let off = 0;
  for (const g of grids) { g.offset = off; off += g.count; }
  const P = off;
  const RAYS = 256, PPR = 16;                       // ray buffer: 16 probes x 256 rays per row
  const rayW = RAYS * PPR, rayH = Math.ceil(P / PPR);
  const PS_STRIDE = 17, PS_PPR = 64;                // probe state: 17 texels per probe
  const psW = PS_STRIDE * PS_PPR, psH = Math.ceil(P / PS_PPR);
  return { fine, coarse, atlasW, atlasH, grids, indoor, solid, P, RAYS, PPR, rayW, rayH, PS_STRIDE, PS_PPR, psW, psH };
}

/**
 * Filterable probe volumes (runtime fast path): every grid's combined SH is also written as z-slices of
 * (r, g, b, aux) blocks below the probe atlas in layer 0 of the GI array texture, so a fragment can sample it
 * with hardware bilinear filtering (2 slices x 4 blocks = 8 fetches instead of a 32-fetch visibility gather).
 * Block per slice: 4 channel blocks of (nx + 1) x (ny + 1) texels (1 texel gutter), slices tiled in rows.
 */
export function layoutVolumes(cfg, texW, texH) {
  let y = Math.ceil(cfg.P * 32 / texW) + 2;
  for (const g of cfg.grids) {
    const [nx, ny, nz] = g.n;
    g.vbw = 4 * (nx + 1); g.vbh = ny + 1;
    g.vspr = Math.max(1, Math.floor(texW / g.vbw));
    g.vx0 = 0; g.vy0 = y;
    g.vrows = Math.ceil(nz / g.vspr) * g.vbh;
    y += g.vrows + 1;
  }
  cfg.volRow0 = cfg.grids[0].vy0; cfg.volRows = y - cfg.volRow0; cfg.texW = texW; cfg.texH = texH;
  if (y > texH) throw new Error(`gi: probe volumes do not fit (${y} > ${texH} rows)`);
  return y;
}
