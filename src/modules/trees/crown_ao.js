// Crown self-occlusion: a leaf-area-density voxel grid over all garden trees, with a min-mip pyramid
// for cone tracing. Sky visibility per point = CIE-overcast-weighted transmittance through foliage along
// 14 cones (zenith, 6 at 45°, 6 near the horizon, nadir/ground). Captures crown interiors (40-70% darker),
// dark gaps between clumps, undersides, and inter-tree shading (a small tree beneath a big one).
const DIRS = (() => {
  const d = [];
  const add = (el, az, w) => { const c = Math.cos(el); d.push([c * Math.cos(az), Math.sin(el), c * Math.sin(az), w]); };
  const L = (el) => (1 + 2 * Math.sin(el)) / 3;                       // CIE overcast luminance
  add(Math.PI / 2, 0, L(Math.PI / 2) * 1.0);
  for (let i = 0; i < 6; i++) add(0.8, i / 6 * Math.PI * 2 + 0.3, L(0.8) * 1.15);
  for (let i = 0; i < 6; i++) add(0.12, i / 6 * Math.PI * 2, L(0.12) * 0.9);
  add(-Math.PI / 2, 0, 0.18);                                          // ground bounce
  return d;
})();

export class FoliageGrid {
  constructor(min, max, cell = 0.3) {
    this.cell = cell;
    this.ox = min.x - 1; this.oy = min.y - 1; this.oz = min.z - 1;
    this.nx = Math.ceil((max.x - min.x + 2) / cell); this.ny = Math.ceil((max.y - min.y + 2) / cell); this.nz = Math.ceil((max.z - min.z + 2) / cell);
    this.d = new Float32Array(this.nx * this.ny * this.nz);
    this.levels = null;
  }
  /** add leaf area (m²) at a point (trilinear splat) */
  splat(x, y, z, area) {
    const c = this.cell, fx = (x - this.ox) / c - 0.5, fy = (y - this.oy) / c - 0.5, fz = (z - this.oz) / c - 0.5;
    const ix = Math.floor(fx), iy = Math.floor(fy), iz = Math.floor(fz), tx = fx - ix, ty = fy - iy, tz = fz - iz;
    const v = area / (c * c * c);
    for (let k = 0; k < 8; k++) {
      const X = ix + (k & 1), Y = iy + ((k >> 1) & 1), Z = iz + ((k >> 2) & 1);
      if (X < 0 || Y < 0 || Z < 0 || X >= this.nx || Y >= this.ny || Z >= this.nz) continue;
      const w = ((k & 1) ? tx : 1 - tx) * (((k >> 1) & 1) ? ty : 1 - ty) * (((k >> 2) & 1) ? tz : 1 - tz);
      this.d[(Z * this.ny + Y) * this.nx + X] += v * w;
    }
  }
  /** build the averaged mip pyramid (density stays in m²/m³) */
  build(nLevels = 5) {
    const L = [{ nx: this.nx, ny: this.ny, nz: this.nz, d: this.d, cell: this.cell }];
    for (let k = 1; k < nLevels; k++) {
      const p = L[k - 1];
      const nx = Math.max(1, Math.ceil(p.nx / 2)), ny = Math.max(1, Math.ceil(p.ny / 2)), nz = Math.max(1, Math.ceil(p.nz / 2));
      const d = new Float32Array(nx * ny * nz);
      for (let z = 0; z < nz; z++) for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
        let s = 0;
        for (let k2 = 0; k2 < 8; k2++) {
          const X = x * 2 + (k2 & 1), Y = y * 2 + ((k2 >> 1) & 1), Z = z * 2 + ((k2 >> 2) & 1);
          if (X < p.nx && Y < p.ny && Z < p.nz) s += p.d[(Z * p.ny + Y) * p.nx + X];
        }
        d[(z * ny + y) * nx + x] = s * 0.125;
      }
      L.push({ nx, ny, nz, d, cell: p.cell * 2 });
    }
    this.levels = L;
  }
  /** precompute a visibility field on pyramid level `lvl` (only near foliage) for fast trilinear lookups */
  buildField(lvl = 1, k = 0.42) {
    const L = this.levels[lvl];
    const f = new Float32Array(L.nx * L.ny * L.nz).fill(1);
    const near = new Uint8Array(L.nx * L.ny * L.nz);
    for (let z = 0; z < L.nz; z++) for (let y = 0; y < L.ny; y++) for (let x = 0; x < L.nx; x++) {
      if (L.d[(z * L.ny + y) * L.nx + x] <= 0) continue;
      for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const X = x + dx, Y = y + dy, Z = z + dz;
        if (X >= 0 && Y >= 0 && Z >= 0 && X < L.nx && Y < L.ny && Z < L.nz) near[(Z * L.ny + Y) * L.nx + X] = 1;
      }
    }
    let n = 0;
    for (let z = 0; z < L.nz; z++) for (let y = 0; y < L.ny; y++) for (let x = 0; x < L.nx; x++) {
      const i = (z * L.ny + y) * L.nx + x; if (!near[i]) continue;
      f[i] = this.visibility(this.ox + (x + 0.5) * L.cell, this.oy + (y + 0.5) * L.cell, this.oz + (z + 0.5) * L.cell, null, k, 0.45); n++;
    }
    this.fieldL = L; this.fieldData = f; this.fieldCount = n;
  }
  /** trilinear lookup of the visibility field (1 outside) */
  field(x, y, z) {
    const L = this.fieldL, f = this.fieldData; if (!L) return 1;
    const fx = (x - this.ox) / L.cell - 0.5, fy = (y - this.oy) / L.cell - 0.5, fz = (z - this.oz) / L.cell - 0.5;
    const ix = Math.floor(fx), iy = Math.floor(fy), iz = Math.floor(fz), tx = fx - ix, ty = fy - iy, tz = fz - iz;
    let s = 0;
    for (let k = 0; k < 8; k++) {
      const X = ix + (k & 1), Y = iy + ((k >> 1) & 1), Z = iz + ((k >> 2) & 1);
      const v = (X < 0 || Y < 0 || Z < 0 || X >= L.nx || Y >= L.ny || Z >= L.nz) ? 1 : f[(Z * L.ny + Y) * L.nx + X];
      s += v * ((k & 1) ? tx : 1 - tx) * (((k >> 1) & 1) ? ty : 1 - ty) * (((k >> 2) & 1) ? tz : 1 - tz);
    }
    return s;
  }
  sample(x, y, z, lvl) {
    const L = this.levels[lvl];
    const X = Math.floor((x - this.ox) / L.cell), Y = Math.floor((y - this.oy) / L.cell), Z = Math.floor((z - this.oz) / L.cell);
    if (X < 0 || Y < 0 || Z < 0 || X >= L.nx || Y >= L.ny || Z >= L.nz) return 0;
    return L.d[(Z * L.ny + Y) * L.nx + X];
  }
  /**
   * Sky visibility 0..1 at p (relative to an unoccluded point with the same normal).
   * n: optional normal [x,y,z] weighting the cones (0.35 + 0.65 * max(0, n·d)). k: extinction (G * LAD).
   */
  visibility(x, y, z, n = null, k = 0.42, start = 0.22, maxD = 9) {
    let sum = 0, ref = 0;
    const maxL = this.levels.length - 1, c0 = this.cell;
    for (const [dx, dy, dz, w0] of DIRS) {
      const w = n ? w0 * (0.35 + 0.65 * Math.max(0, n[0] * dx + n[1] * dy + n[2] * dz)) : w0;
      let tau = 0, t = start;
      while (t < maxD && tau < 6) {
        const r = t * 0.5;                                 // cone radius (~53° aperture)
        let lvl = 0, cs = c0;
        while (lvl < maxL && cs * 2 <= r) { lvl++; cs *= 2; }
        const step = Math.max(cs, c0 * 0.75);
        tau += this.sample(x + dx * t, y + dy * t, z + dz * t, lvl) * k * step;
        t += step;
      }
      sum += w * Math.exp(-tau); ref += w;
    }
    return ref > 0 ? sum / ref : 1;
  }
}
