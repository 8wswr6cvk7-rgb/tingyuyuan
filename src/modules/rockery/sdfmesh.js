// 叠石 — SDF grid, naive Surface Nets mesher and attribute baking.
// Pure JS (no three.js) so it runs inside Web Workers as well as on the main thread.
//
//   const g = new Grid(min, max, cell);         // sample lattice, field initialised to FAR (air)
//   g.forBox(lo, hi, (i, x, y, z) => ...)       // visit samples in a world AABB
//   const m = surfaceNets(g);                   // { pos, index, vcell }
//   const a = bakeAttributes(g, m, opts);       // normals, aRock (ao, convexity, tint), uv
export const FAR = 1.0;

export class Grid {
  constructor(min, max, cell) {
    this.cell = cell;
    this.ox = min[0]; this.oy = min[1]; this.oz = min[2];
    this.nx = Math.max(3, Math.ceil((max[0] - min[0]) / cell) + 1);
    this.ny = Math.max(3, Math.ceil((max[1] - min[1]) / cell) + 1);
    this.nz = Math.max(3, Math.ceil((max[2] - min[2]) / cell) + 1);
    this.n = this.nx * this.ny * this.nz;
    this.d = new Float32Array(this.n).fill(FAR);
    this.id = new Uint16Array(this.n);
  }
  /** Visit every sample in world AABB [lo,hi]. fn(index, x, y, z). */
  forBox(lo, hi, fn) {
    const c = this.cell, nx = this.nx, ny = this.ny;
    const i0 = Math.max(0, Math.floor((lo[0] - this.ox) / c)), i1 = Math.min(this.nx - 1, Math.ceil((hi[0] - this.ox) / c));
    const j0 = Math.max(0, Math.floor((lo[1] - this.oy) / c)), j1 = Math.min(this.ny - 1, Math.ceil((hi[1] - this.oy) / c));
    const k0 = Math.max(0, Math.floor((lo[2] - this.oz) / c)), k1 = Math.min(this.nz - 1, Math.ceil((hi[2] - this.oz) / c));
    for (let k = k0; k <= k1; k++) {
      const z = this.oz + k * c;
      for (let j = j0; j <= j1; j++) {
        const y = this.oy + j * c, row = nx * (j + ny * k);
        for (let i = i0; i <= i1; i++) fn(row + i, this.ox + i * c, y, z);
      }
    }
  }
  /** Visit columns (x,z) of the whole grid: fn(i, k, x, z). */
  forColumns(fn) {
    for (let k = 0; k < this.nz; k++) for (let i = 0; i < this.nx; i++) fn(i, k, this.ox + i * this.cell, this.oz + k * this.cell);
  }
  /** Trilinear sample (world coords). Outside the lattice = FAR. */
  sample(x, y, z) {
    const c = this.cell;
    const fx = (x - this.ox) / c, fy = (y - this.oy) / c, fz = (z - this.oz) / c;
    if (fx < 0 || fy < 0 || fz < 0 || fx >= this.nx - 1 || fy >= this.ny - 1 || fz >= this.nz - 1) return FAR;
    const i = fx | 0, j = fy | 0, k = fz | 0;
    const tx = fx - i, ty = fy - j, tz = fz - k;
    const nx = this.nx, nxy = nx * this.ny, d = this.d;
    const b = i + nx * j + nxy * k;
    const c00 = d[b] + (d[b + 1] - d[b]) * tx;
    const c10 = d[b + nx] + (d[b + nx + 1] - d[b + nx]) * tx;
    const c01 = d[b + nxy] + (d[b + nxy + 1] - d[b + nxy]) * tx;
    const c11 = d[b + nxy + nx] + (d[b + nxy + nx + 1] - d[b + nxy + nx]) * tx;
    const c0 = c00 + (c10 - c00) * ty, c1 = c01 + (c11 - c01) * ty;
    return c0 + (c1 - c0) * tz;
  }
  /** Force the outer shell of samples to air so every mesh is closed. */
  sealBorder() {
    const { nx, ny, nz, d } = this;
    for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      if (i === 0 || j === 0 || k === 0 || i === nx - 1 || j === ny - 1 || k === nz - 1) {
        const q = i + nx * (j + ny * k); if (d[q] < 0.001) d[q] = 0.001 + (d[q] < 0 ? 0 : d[q]);
      }
    }
  }
}

/**
 * Coarser copy of a grid (every f-th sample) — the far LODs are meshed from the same field, so the levels match.
 * avg: tent-filtered (low-pass before decimation) so sub-cell relief of the fine level does not alias into the coarse mesh.
 */
export function downsample(g, f, avg = true) {
  const h = Object.create(Grid.prototype);
  h.cell = g.cell * f; h.ox = g.ox; h.oy = g.oy; h.oz = g.oz;
  h.nx = Math.floor((g.nx - 1) / f) + 1; h.ny = Math.floor((g.ny - 1) / f) + 1; h.nz = Math.floor((g.nz - 1) / f) + 1;
  h.n = h.nx * h.ny * h.nz;
  h.d = new Float32Array(h.n); h.id = new Uint16Array(h.n);
  const gnx = g.nx, gnxy = g.nx * g.ny, d = g.d;
  // separable tent weights over offsets -(f-1)..(f-1)
  const W = []; for (let o = -(f - 1); o <= f - 1; o++) W.push([o, f - Math.abs(o)]);
  for (let k = 0; k < h.nz; k++) for (let j = 0; j < h.ny; j++) {
    const src = gnx * (j * f + g.ny * k * f), dst = h.nx * (j + h.ny * k);
    for (let i = 0; i < h.nx; i++) {
      const c = src + i * f;
      h.id[dst + i] = g.id[c];
      const v0 = d[c];
      if (!avg || Math.abs(v0) > 2.5 * h.cell) { h.d[dst + i] = v0; continue; }
      const gi = i * f, gj = j * f, gk = k * f;
      let s = 0, ws = 0;
      for (const [oz, wz] of W) {
        const zz = gk + oz; if (zz < 0 || zz >= g.nz) continue;
        for (const [oy, wy] of W) {
          const yy = gj + oy; if (yy < 0 || yy >= g.ny) continue;
          const row = gnx * yy + gnxy * zz, wzy = wz * wy;
          for (const [ox, wx] of W) {
            const xx = gi + ox; if (xx < 0 || xx >= gnx) continue;
            const w = wzy * wx; s += d[row + xx] * w; ws += w;
          }
        }
      }
      h.d[dst + i] = s / ws;
    }
  }
  return h;
}

/**
 * Low-pass the field (separable 1-2-1 binomial, `passes` times) before meshing: closes sub-cell perforations (the
 * square "voxel pockets" of round 2), removes sub-cell fins / spikes and softens surface-net stair steps.
 */
export function smoothField(g, passes = 1) {
  // in place, one line buffer per axis (compound grids reach ~12 M samples: no full-size temp copy)
  const { nx, ny, nz, d } = g, nxy = nx * ny;
  const line = new Float32Array(Math.max(nx, ny, nz));
  const run = (start, stride, n) => {
    for (let q = 0; q < n; q++) line[q] = d[start + q * stride];
    for (let q = 1; q < n - 1; q++) d[start + q * stride] = 0.5 * line[q] + 0.25 * (line[q - 1] + line[q + 1]);
  };
  for (let p = 0; p < passes; p++) {
    for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) run(nx * (j + ny * k), 1, nx);
    for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) run(i + nxy * k, nx, ny);
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) run(i + nx * j, nxy, nz);
  }
}

/**
 * r7 (R3b/c): in-place separable 5-tap low-pass (-1 4 10 4 -1)/16 for the NORMAL field of the near level: zero response at
 * the lattice Nyquist (no per-cell stud grid) but 3-cell crests keep .44 / 4-cell cups .75 of their slope (the 1-2-1 pre-
 * filter keeps .25 / .5: the 'wax' / smoke shading of crisp projected vertices).
 */
export function sharpSmoothField(g) {
  const { nx, ny, nz, d } = g, nxy = nx * ny;
  const line = new Float32Array(Math.max(nx, ny, nz));
  const run = (start, stride, n) => {
    for (let q = 0; q < n; q++) line[q] = d[start + q * stride];
    for (let q = 2; q < n - 2; q++) d[start + q * stride] = 0.625 * line[q] + 0.25 * (line[q - 1] + line[q + 1]) - 0.0625 * (line[q - 2] + line[q + 2]);
  };
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) run(nx * (j + ny * k), 1, nx);
  for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) run(i + nxy * k, nx, ny);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) run(i + nx * j, nxy, nz);
}

/**
 * r5: pull every vertex onto the zero set of `g` (Newton steps along the trilinear gradient, move clamped to maxMove
 * cells). Surface-net vertices sit at the mean of the edge crossings and Taubin smoothing moves them off the surface:
 * that rounds crests / hole lips and leaves stair-step facets on gently sloped faces (detail#1). Projecting back onto
 * the field (the UNSMOOTHED one when the caller kept it) restores crisp 皱 crests and lips up to the lattice limit.
 */
export function projectToSurface(m, g, iters = 2, maxMove = 0.6) {
  const p = m.pos, c = g.cell, h = c * 0.5, lim = maxMove * c, ic = 1 / c;
  for (let v = 0; v < p.length; v += 3) {
    const x0 = p[v], y0 = p[v + 1], z0 = p[v + 2];
    let x = x0, y = y0, z = z0;
    for (let it = 0; it < iters; it++) {
      const f = g.sample(x, y, z);
      if (f >= 0.999 || f <= -0.999) break;
      const gx = (g.sample(x + h, y, z) - g.sample(x - h, y, z)) * ic;
      const gy = (g.sample(x, y + h, z) - g.sample(x, y - h, z)) * ic;
      const gz = (g.sample(x, y, z + h) - g.sample(x, y, z - h)) * ic;
      const L2 = gx * gx + gy * gy + gz * gz;
      if (L2 < 0.04) break;   // flat / ambiguous field (inside a fin): leave the vertex alone
      const s = f / L2;
      x -= gx * s; y -= gy * s; z -= gz * s;
    }
    let dx = x - x0, dy = y - y0, dz = z - z0;
    const L = Math.hypot(dx, dy, dz);
    if (L > lim) { const s = lim / L; dx *= s; dy *= s; dz *= s; }
    p[v] = x0 + dx; p[v + 1] = y0 + dy; p[v + 2] = z0 + dz;
  }
}

// cube corner offsets (bit0 = x, bit1 = y, bit2 = z) and the 12 edges
const EDGES = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
const CO = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]];

/** Naive surface nets. Returns { pos: Float32Array, index: Uint32Array, vcell: Int32Array(sample index of cell origin) }. */
export function surfaceNets(g) {
  const { nx, ny, nz, d, cell } = g;
  const cx = nx - 1, cy = ny - 1;
  const cellVert = new Int32Array(cx * cy * (nz - 1)).fill(-1);
  let pos = new Float32Array(1 << 14), vcell = new Int32Array(1 << 12), nv = 0;
  const v = new Float32Array(8);
  const nxy = nx * ny;
  for (let k = 0; k < nz - 1; k++) for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
    const b = i + nx * j + nxy * k;
    v[0] = d[b]; v[1] = d[b + 1]; v[2] = d[b + nx]; v[3] = d[b + nx + 1];
    v[4] = d[b + nxy]; v[5] = d[b + nxy + 1]; v[6] = d[b + nxy + nx]; v[7] = d[b + nxy + nx + 1];
    let mask = 0;
    for (let q = 0; q < 8; q++) if (v[q] < 0) mask |= 1 << q;
    if (mask === 0 || mask === 255) continue;
    let sx = 0, sy = 0, sz = 0, cnt = 0;
    for (let e = 0; e < 12; e++) {
      const a = EDGES[e][0], bb = EDGES[e][1];
      if (((mask >> a) & 1) === ((mask >> bb) & 1)) continue;
      const t = v[a] / (v[a] - v[bb]);
      const A = CO[a], B = CO[bb];
      sx += A[0] + (B[0] - A[0]) * t; sy += A[1] + (B[1] - A[1]) * t; sz += A[2] + (B[2] - A[2]) * t; cnt++;
    }
    if (nv * 3 + 3 > pos.length) { const p2 = new Float32Array(pos.length * 2); p2.set(pos); pos = p2; }
    if (nv + 1 > vcell.length) { const c2 = new Int32Array(vcell.length * 2); c2.set(vcell); vcell = c2; }
    pos[nv * 3] = g.ox + (i + sx / cnt) * cell;
    pos[nv * 3 + 1] = g.oy + (j + sy / cnt) * cell;
    pos[nv * 3 + 2] = g.oz + (k + sz / cnt) * cell;
    vcell[nv] = b;
    cellVert[i + cx * (j + cy * k)] = nv++;
  }
  // faces
  let index = new Uint32Array(1 << 15), ni = 0;
  const C = (i, j, k) => cellVert[i + cx * (j + cy * k)];
  const P = pos;
  const quad = (a, b, c, e, flip) => {
    if (a < 0 || b < 0 || c < 0 || e < 0) return;
    if (ni + 6 > index.length) { const i2 = new Uint32Array(index.length * 2); i2.set(index); index = i2; }
    // split along the shorter diagonal
    const dac = (P[a * 3] - P[c * 3]) ** 2 + (P[a * 3 + 1] - P[c * 3 + 1]) ** 2 + (P[a * 3 + 2] - P[c * 3 + 2]) ** 2;
    const dbe = (P[b * 3] - P[e * 3]) ** 2 + (P[b * 3 + 1] - P[e * 3 + 1]) ** 2 + (P[b * 3 + 2] - P[e * 3 + 2]) ** 2;
    let t;
    if (dac <= dbe) t = [a, b, c, a, c, e]; else t = [a, b, e, b, c, e];
    if (flip) { [t[1], t[2]] = [t[2], t[1]]; [t[4], t[5]] = [t[5], t[4]]; }
    for (let q = 0; q < 6; q++) index[ni++] = t[q];
  };
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const s = i + nx * j + nxy * k;
    const in0 = d[s] < 0;
    // x edge
    if (i < nx - 1 && j > 0 && k > 0 && j < ny - 1 && k < nz - 1) {
      const in1 = d[s + 1] < 0;
      if (in0 !== in1) quad(C(i, j - 1, k - 1), C(i, j, k - 1), C(i, j, k), C(i, j - 1, k), !in0);
    }
    // y edge
    if (j < ny - 1 && i > 0 && k > 0 && i < nx - 1 && k < nz - 1) {
      const in1 = d[s + nx] < 0;
      if (in0 !== in1) quad(C(i - 1, j, k - 1), C(i - 1, j, k), C(i, j, k), C(i, j, k - 1), !in0);
    }
    // z edge
    if (k < nz - 1 && i > 0 && j > 0 && i < nx - 1 && j < ny - 1) {
      const in1 = d[s + nxy] < 0;
      if (in0 !== in1) quad(C(i - 1, j - 1, k), C(i, j - 1, k), C(i, j, k), C(i - 1, j, k), !in0);
    }
  }
  return { pos: pos.slice(0, nv * 3), index: index.slice(0, ni), vcell: vcell.slice(0, nv), nv };
}

/** One pass of mild Laplacian relaxation along the surface (keeps detail, removes stair-steps). */
export function relax(m, amount = 0.35, iterations = 1) {
  for (let it = 0; it < iterations; it++) lapStep(m, amount);
}
function lapStep(m, amount) {
  const { pos, index, nv } = m;
  const acc = new Float32Array(nv * 3), cnt = new Uint16Array(nv);
  for (let t = 0; t < index.length; t += 3) {
    const a = index[t], b = index[t + 1], c = index[t + 2];
    acc[a * 3] += pos[b * 3] + pos[c * 3]; acc[a * 3 + 1] += pos[b * 3 + 1] + pos[c * 3 + 1]; acc[a * 3 + 2] += pos[b * 3 + 2] + pos[c * 3 + 2];
    acc[b * 3] += pos[a * 3] + pos[c * 3]; acc[b * 3 + 1] += pos[a * 3 + 1] + pos[c * 3 + 1]; acc[b * 3 + 2] += pos[a * 3 + 2] + pos[c * 3 + 2];
    acc[c * 3] += pos[a * 3] + pos[b * 3]; acc[c * 3 + 1] += pos[a * 3 + 1] + pos[b * 3 + 1]; acc[c * 3 + 2] += pos[a * 3 + 2] + pos[b * 3 + 2];
    cnt[a] += 2; cnt[b] += 2; cnt[c] += 2;
  }
  for (let v = 0; v < nv; v++) {
    if (!cnt[v]) continue;
    for (let q = 0; q < 3; q++) pos[v * 3 + q] += (acc[v * 3 + q] / cnt[v] - pos[v * 3 + q]) * amount;
  }
}
/** Taubin lambda|mu smoothing: removes surface-net stair steps without the shrinkage / crest melting of plain Laplacian. */
export function taubin(m, lambda = 0.5, iterations = 1, mu = -0.53) {
  for (let it = 0; it < iterations; it++) { lapStep(m, lambda); lapStep(m, mu * lambda / 0.5); }
}

/**
 * Collapse needle triangles (longest edge^2 / (2 * area) > maxAsp, with a short edge) into their short edge, then drop
 * the degenerate triangles and unused vertices. Returns a new mesh { pos, index, vcell, nv, collapsed }.
 */
export function collapseSlivers(m, maxAsp = 20) {
  const { pos, index, nv, vcell } = m;
  const rep = new Int32Array(nv); for (let i = 0; i < nv; i++) rep[i] = i;
  const find = (a) => { while (rep[a] !== a) { rep[a] = rep[rep[a]]; a = rep[a]; } return a; };
  const lock = new Uint8Array(nv);
  let collapsed = 0;
  const d2 = (a, b) => (pos[a * 3] - pos[b * 3]) ** 2 + (pos[a * 3 + 1] - pos[b * 3 + 1]) ** 2 + (pos[a * 3 + 2] - pos[b * 3 + 2]) ** 2;
  for (let t = 0; t < index.length; t += 3) {
    const a = find(index[t]), b = find(index[t + 1]), c = find(index[t + 2]);
    if (a === b || b === c || a === c) continue;
    const ux = pos[b * 3] - pos[a * 3], uy = pos[b * 3 + 1] - pos[a * 3 + 1], uz = pos[b * 3 + 2] - pos[a * 3 + 2];
    const vx = pos[c * 3] - pos[a * 3], vy = pos[c * 3 + 1] - pos[a * 3 + 1], vz = pos[c * 3 + 2] - pos[a * 3 + 2];
    const area2 = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
    const eab = d2(a, b), ebc = d2(b, c), eca = d2(c, a);
    const emax = Math.max(eab, ebc, eca), emin = Math.min(eab, ebc, eca);
    if (emax < maxAsp * area2 || emin > 0.12 * emax) continue;   // not a needle (caps keep: no short edge)
    let p, q;
    if (emin === eab) { p = a; q = b; } else if (emin === ebc) { p = b; q = c; } else { p = c; q = a; }
    if (lock[p] || lock[q]) continue;
    for (let k = 0; k < 3; k++) pos[p * 3 + k] = 0.5 * (pos[p * 3 + k] + pos[q * 3 + k]);
    rep[q] = p; lock[p] = lock[q] = 1; collapsed++;
  }
  if (!collapsed) return { ...m, collapsed: 0 };
  const out = new Uint32Array(index.length); let w = 0;
  for (let t = 0; t < index.length; t += 3) {
    const a = find(index[t]), b = find(index[t + 1]), c = find(index[t + 2]);
    if (a === b || b === c || a === c) continue;
    out[w++] = a; out[w++] = b; out[w++] = c;
  }
  const remap = new Int32Array(nv).fill(-1); let nn = 0;
  for (let i = 0; i < w; i++) if (remap[out[i]] < 0) remap[out[i]] = nn++;
  const P = new Float32Array(nn * 3), VC = new Int32Array(nn);
  for (let v = 0; v < nv; v++) if (remap[v] >= 0) { const q = remap[v]; P[q * 3] = pos[v * 3]; P[q * 3 + 1] = pos[v * 3 + 1]; P[q * 3 + 2] = pos[v * 3 + 2]; VC[q] = vcell[v]; }
  const I = out.slice(0, w); for (let i = 0; i < I.length; i++) I[i] = remap[I[i]];
  return { pos: P, index: I, vcell: VC, nv: nn, collapsed };
}

/** Mesh validation: connected components, max edge, needle count and an edge-length histogram (in cells). */
export function meshStats(m, cell) {
  const { pos, index, nv } = m;
  const parent = new Int32Array(nv); for (let i = 0; i < nv; i++) parent[i] = i;
  const find = (a) => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; };
  const hist = [0, 0, 0, 0, 0];   // longest edge / cell: <0.25, <0.75, <1.5, <3, >=3
  let maxE = 0, needles = 0;
  for (let t = 0; t < index.length; t += 3) {
    const a = index[t], b = index[t + 1], c = index[t + 2];
    let x = find(a), y = find(b); if (x !== y) parent[x] = y; x = find(a); y = find(c); if (x !== y) parent[x] = y;
    const e1 = Math.hypot(pos[a * 3] - pos[b * 3], pos[a * 3 + 1] - pos[b * 3 + 1], pos[a * 3 + 2] - pos[b * 3 + 2]);
    const e2 = Math.hypot(pos[b * 3] - pos[c * 3], pos[b * 3 + 1] - pos[c * 3 + 1], pos[b * 3 + 2] - pos[c * 3 + 2]);
    const e3 = Math.hypot(pos[c * 3] - pos[a * 3], pos[c * 3 + 1] - pos[a * 3 + 1], pos[c * 3 + 2] - pos[a * 3 + 2]);
    const emax = Math.max(e1, e2, e3) / cell;
    hist[emax < 0.25 ? 0 : emax < 0.75 ? 1 : emax < 1.5 ? 2 : emax < 3 ? 3 : 4]++;
    maxE = Math.max(maxE, emax);
    const ux = pos[b * 3] - pos[a * 3], uy = pos[b * 3 + 1] - pos[a * 3 + 1], uz = pos[b * 3 + 2] - pos[a * 3 + 2];
    const vx = pos[c * 3] - pos[a * 3], vy = pos[c * 3 + 1] - pos[a * 3 + 1], vz = pos[c * 3 + 2] - pos[a * 3 + 2];
    const area2 = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / (cell * cell);
    if (emax * emax > 20 * area2) needles++;
  }
  const roots = new Set(); for (let i = 0; i < index.length; i++) roots.add(find(index[i]));
  return { comps: roots.size, maxE: +maxE.toFixed(2), needles, hist };
}

/**
 * Bake per-vertex attributes from the field:
 *  normal  — field gradient (smooth, matches the SDF)
 *  aRock   — x: ambient occlusion (1 open .. 0 deep cavity), y: convexity 0..1 (0.5 flat, >0.5 edges/ridges),
 *            z: per-stone tint 0..1 (+ material kind offset: +2 stone shoot, +4 yellowstone, +6 pebble — see material.js),
 *            w: water-stain potential 0..1 (a hollow or a run-off edge just above this vertical face)
 *  uv      — box projection in metres (fallback for UV-mapped materials)
 * opts: { aoScale (m), ground: fn(x,z)->y | null, tints: Float32Array per stone id, kindOf: Float32Array per stone id,
 *         kind: constant kind offset, idGrid: grid whose .id the mesh's vcell indexes (LOD), idAt: fn(x,y,z)->id, dripScale }
 */
export function bakeAttributes(g, m, opts = {}) {
  const { pos, nv } = m;
  const normal = new Float32Array(nv * 3), rock = new Float32Array(nv * 4), uv = new Float32Array(nv * 2);
  const h = g.cell * (opts.normalH ?? 0.75);
  const S = (x, y, z) => g.sample(x, y, z);
  // r7 (R3b/c 'wax' shading): normals from the RAW (unsmoothed) field the vertices were projected onto (opts.nGrid). The
  // central difference spans exactly one cell each way (hN = cell), i.e. the trilinear interpolation of the lattice central
  // differences: C0-continuous, so no per-cell checker (the r6 s3 alias came from h = .75 cell on the raw field); without the
  // 1-2-1 pre-filter the crests / cup lips / flutes the projected vertices carry are shaded crisp instead of as soft lumps
  const NG = opts.nGrid || null, hN = NG ? NG.cell * (opts.nRawH ?? 1) : h, nRawK0 = NG ? (opts.nRawK ?? 1) : 0, nMask = NG && !opts.normalRaw ? opts.nMask || null : null;
  const SN = NG ? (x, y, z) => NG.sample(x, y, z) : S;
  const ground = opts.ground || null;
  const SA = ground ? (x, y, z) => Math.min(S(x, y, z), (y - ground(x, z)) * 0.9) : S;
  const aoR = opts.aoScale ?? 0.25;
  const dists = [0.12, 0.3, 0.6, 1.0].map((f) => f * aoR);
  const lapH = Math.max(g.cell * 1.5, aoR * 0.12);
  const idG = opts.idGrid || g;
  const kindC = opts.kind ?? 0;
  const dS = opts.dripScale ?? 1;
  const DRIP_T = [0.05, 0.11, 0.19, 0.3, 0.45, 0.62].map((t) => t * dS);
  const dLapH = Math.max(g.cell * 1.2, 0.035 * dS);
  const lapAt = (x, y, z, c0, hh) => (S(x + hh, y, z) + S(x - hh, y, z) + S(x, y + hh, z) + S(x, y - hh, z) + S(x, y, z + hh) + S(x, y, z - hh) - 6 * c0) / (hh * hh);
  // r7 (R3b 'milky wisps in the recesses'): the AO above only looks 0.12-1.0 x aoScale around the normal, so an up-facing bump
  // deep in an alcove under an overhang kept AO ~0.9 and took the full sky irradiance (rkI in material.js): soft pale glowing
  // patches = the wisps (they persist with fx=none / GTAO off / rock only). SKY VISIBILITY: march 13 sky directions (upper
  // hemisphere, cosine x overcast-zenith weighted) up to skyR through the field; the AO is scaled by it (opts.skyK, 0 = off).
  const skyK = opts.skyK ?? 0, skyR = opts.skyR ?? 1.4, skyStep = Math.max(g.cell * 0.9, 0.02), skyOff = Math.max(g.cell * 1.5, 0.035);
  const SKY = [];
  if (skyK > 0) { SKY.push([0, 1, 0]); for (const [el, n0] of [[0.95, 6], [0.42, 6]]) for (let q = 0; q < n0; q++) { const a = (q + (el < 0.5 ? 0.5 : 0)) * Math.PI * 2 / n0, c = Math.cos(el); SKY.push([Math.cos(a) * c, Math.sin(el), Math.sin(a) * c]); } }
  for (let v = 0; v < nv; v++) {
    const x = pos[v * 3], y = pos[v * 3 + 1], z = pos[v * 3 + 2];
    let gx = SN(x + hN, y, z) - SN(x - hN, y, z), gy = SN(x, y + hN, z) - SN(x, y - hN, z), gz = SN(x, y, z + hN) - SN(x, y, z - hN);
    const nRawK = nMask ? nMask(x, y, z) : nRawK0;   // r7 fix1: raw-field normals only near the pendant cut planes (crisp fracture faces)
    if (nRawK < 1) {   // blend with the smoothed-field normal (k = share of the raw one)
      const Lr = Math.hypot(gx, gy, gz) || 1;
      let sx = S(x + h, y, z) - S(x - h, y, z), sy = S(x, y + h, z) - S(x, y - h, z), sz = S(x, y, z + h) - S(x, y, z - h);
      const Ls = Math.hypot(sx, sy, sz) || 1;
      gx = nRawK * gx / Lr + (1 - nRawK) * sx / Ls; gy = nRawK * gy / Lr + (1 - nRawK) * sy / Ls; gz = nRawK * gz / Lr + (1 - nRawK) * sz / Ls;
    }
    let L = Math.hypot(gx, gy, gz) || 1;
    gx /= L; gy /= L; gz /= L;
    normal[v * 3] = gx; normal[v * 3 + 1] = gy; normal[v * 3 + 2] = gz;
    // tangent basis
    let tx, ty, tz;
    if (Math.abs(gy) < 0.9) { tx = gz; ty = 0; tz = -gx; } else { tx = 0; ty = -gz; tz = gy; }
    L = Math.hypot(tx, ty, tz); tx /= L; ty /= L; tz /= L;
    const bx = gy * tz - gz * ty, by = gz * tx - gx * tz, bz = gx * ty - gy * tx;
    // AO: normal + 4 tilted directions, several distances
    let occ = 0, wsum = 0;
    for (let dir = 0; dir < 5; dir++) {
      let dx = gx, dy = gy, dz = gz;
      if (dir > 0) {
        const a = (dir - 1) * Math.PI / 2 + 0.4, s = 0.75;
        const ca = Math.cos(a) * s, sa = Math.sin(a) * s;
        dx = gx + tx * ca + bx * sa; dy = gy + ty * ca + by * sa; dz = gz + tz * ca + bz * sa;
        const l = Math.hypot(dx, dy, dz); dx /= l; dy /= l; dz /= l;
      }
      for (let q = 0; q < dists.length; q++) {
        const t = dists[q];
        const dd = SA(x + dx * t, y + dy * t, z + dz * t);
        const w = 1 / (1 + q * 0.6);
        occ += w * Math.min(1, Math.max(0, (t - Math.max(dd, 0)) / t));
        wsum += w;
      }
    }
    let ao = Math.max(0, Math.min(1, 1 - 1.5 * occ / wsum));
    let sky = 1;
    if (skyK > 0) {
      let vs = 0, ws = 0;
      const ox = x + gx * skyOff, oy = y + gy * skyOff, oz = z + gz * skyOff;
      for (let q = 0; q < SKY.length; q++) {
        const D = SKY[q], c = gx * D[0] + gy * D[1] + gz * D[2];
        if (c <= 0.05) continue;
        const w = c * (0.35 + 0.65 * D[1]);
        let t = 0, vis = 1;
        while (t < skyR) {
          const dd = SA(ox + D[0] * t, oy + D[1] * t, oz + D[2] * t);
          if (dd < 0.004) { vis = Math.min(1, Math.max(0, (t - 0.45 * skyR) / (0.55 * skyR))); vis *= vis; break; }
          t += Math.max(dd * 0.85, skyStep);
        }
        vs += w * vis; ws += w;
      }
      if (ws > 0) sky = vs / ws;
      ao *= 1 - skyK * (1 - sky);
    }
    // convexity from the Laplacian
    const c0 = S(x, y, z);
    const lap = lapAt(x, y, z, c0, lapH);
    const conv = Math.max(0, Math.min(1, 0.5 + lap * lapH * 0.35));
    // water-stain potential: march up the face; a hollow (concave pocket) or a run-off edge (the face turns away)
    // just above feeds dark streaks down this face. Overhang above = sheltered (stop).
    let drip = 0;
    const vfac = 1 - Math.min(1, Math.max(0, (gy - 0.3) / 0.45));
    if (vfac > 0) {
      let top = 0, cav = 0;
      for (let q = 0; q < DRIP_T.length; q++) {
        const t = DRIP_T[q];
        const qx = x + gx * 0.012, qy = y + t, qz = z + gz * 0.012;
        const dq = S(qx, qy, qz);
        if (dq < -0.008) break;
        const fall = 1 - t / (0.8 * dS);
        if (dq > 0.045 + t * 0.12) { top = Math.max(top, fall); break; }
        const lq = lapAt(qx, qy, qz, dq, dLapH);
        cav = Math.max(cav, Math.min(1, Math.max(0, -lq * dLapH * 0.9)) * fall);
      }
      drip = vfac * Math.min(1, 0.5 * top + cav);
    }
    const id = opts.idAt ? opts.idAt(x, y, z) : idG.id[m.vcell[v]];
    const kind = kindC + (opts.kindOf ? (opts.kindOf[id] ?? 0) : 0);
    rock[v * 4] = ao; rock[v * 4 + 1] = opts.skyDbg ? sky : conv; rock[v * 4 + 2] = kind + Math.min(0.999, opts.tints ? (opts.tints[id] ?? 0.5) : 0.5); rock[v * 4 + 3] = drip;
    // box-projected uv in metres
    const ax = Math.abs(gx), ay = Math.abs(gy), az = Math.abs(gz);
    if (ay >= ax && ay >= az) { uv[v * 2] = x; uv[v * 2 + 1] = z; } else if (ax >= az) { uv[v * 2] = z; uv[v * 2 + 1] = y; } else { uv[v * 2] = x; uv[v * 2 + 1] = y; }
  }
  return { normal, rock, uv };
}

/**
 * r7 (R3a 'melted pendant drip fingers'): the 'fingers' are vertical ribs / thin lobes whose free lower END is a rounded
 * bulb (surface-net + Taubin rounding of a flute rib that stops at an undercut). Find those ends and break them off with a
 * tilted, slightly rough fracture plane (sharp max: a crisp broken end instead of a wax drip).
 *  thin  T = solid removed by a horizontal (2R+1)^2 square opening of its y slice (ribs, fins, fingers, lips); the rest = body
 *  end     = cluster (>= minA voxels, footprint <= maxW) of thin voxels with open air >= gap below, the thin part going on
 *            >= up above and no body within +-prot cells horizontally over that height (a protruding rib / finger end)
 * Each end is cut at (lowest + cutH) by a plane tilted 12-30 deg; only thin voxels and air change (never the body), so the
 * wall behind a rib keeps its form. opts: { r, maxW, up, gap, prot, minA, cutH, seed }. Returns { ends, kept, cut, ms, list }.
 */
export function cutPendants(g, opts = {}) {
  const t0 = Date.now();
  const { nx, ny, nz, d, cell } = g, nxy = nx * ny, N = g.n;
  const R = Math.max(2, Math.round((opts.r ?? 0.085) / cell));
  const M = new Uint8Array(N);
  // r7 fix1: opts.topo - detect on the 1-2-1 smoothed field (= the mesh topology: a 1-cell thread joining a lobe to the stone
  // below vanishes there, so the lobe is a free-hanging end); the cut itself is written into the raw field as before
  let dT = d;
  if (opts.topo) { const tg = Object.create(Object.getPrototypeOf(g)); Object.assign(tg, g); tg.d = d.slice(); smoothField(tg, 1); dT = tg.d; }
  let j0 = ny, j1 = -1;
  for (let q = 0; q < N; q++) if (dT[q] < 0) { M[q] = 1; const j = ((q / nx) | 0) % ny; if (j < j0) j0 = j; if (j > j1) j1 = j; }
  dT = null;
  if (j1 < 0) return { ends: 0, kept: 0, cut: 0, ms: 0, list: [], boxes: [] };
  // r7 fix1 (G2: ground cover re-scattered garden-wide): plants.js / rainocc.js read the rocks' TOP-DOWN max height and the
  // plant scatter draws from one sequential RNG, so ANY changed texel shifts every later candidate. opts.cov = [lateral,
  // vertical] cells: an end is cut only if every column within +-lateral of its cut footprint has its TOPMOST solid more than
  // `vertical` cells above the cut band (a pendant under its own block); the mesh changes (field filter, Taubin, projection)
  // reach < 6 cells, so the top surface - the top-down height - stays bit-identical (verified: _tools/topdown.mjs)
  const cov = opts.cov || null, top = cov ? new Int16Array(nx * nz).fill(-1) : null;
  if (cov) for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) { for (let j = ny - 1; j >= 0; j--) if (d[i + nx * j + nxy * k] < 0) { top[i + nx * k] = j; break; } }
  const S = nx * nz, A = new Uint8Array(S), Bf = new Uint8Array(S), C = new Uint8Array(S), T = new Uint8Array(N);
  // 1-D window filters along x (stride 1) or z (stride nx) on an nx * nz slice: all (erode) / any (dilate) within +-r
  const win = (src, dst, r, all, alongX) => {
    const n = alongX ? nx : nz, m = alongX ? nz : nx, st = alongX ? 1 : nx, ln = alongX ? nx : 1;
    for (let b = 0; b < m; b++) {
      const base = b * ln; let cnt = 0;
      for (let a = 0; a <= Math.min(r, n - 1); a++) cnt += src[base + a * st];
      for (let a = 0; a < n; a++) {
        const lo = a - r, hi = a + r, w = Math.min(hi, n - 1) - Math.max(lo, 0) + 1;
        dst[base + a * st] = all ? (cnt === 2 * r + 1 && w === 2 * r + 1 ? 1 : 0) : (cnt > 0 ? 1 : 0);
        if (lo >= 0) cnt -= src[base + lo * st];
        if (hi + 1 < n) cnt += src[base + (hi + 1) * st];
      }
    }
  };
  for (let j = j0; j <= j1; j++) {
    let any = 0;
    for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) { const v = M[i + nx * j + nxy * k]; A[i + nx * k] = v; any |= v; }
    if (!any) continue;
    win(A, Bf, R, true, true); win(Bf, C, R, true, false);      // C = eroded
    win(C, Bf, R, false, true); win(Bf, C, R, false, false);    // C = opened ('thick' body)
    for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) { const s = i + nx * k; if (A[s] && !C[s]) T[i + nx * j + nxy * k] = 1; }
  }
  // rib-END voxels: thin, open air for >= gap cells below, the thin part continues >= up cells above, and no body voxel within
  // +-prot cells horizontally over that height (a protruding rib / finger, not a skin bump or a flute fading out on a face)
  const maxW = Math.round((opts.maxW ?? 0.25) / cell), up = Math.max(2, Math.round((opts.up ?? 0.08) / cell)), minA = opts.minA ?? 3;
  const gap = Math.max(2, Math.round((opts.gap ?? 0.08) / cell)), prot = Math.max(1, Math.round((opts.prot ?? 0.04) / cell));
  const cutH = opts.cutH ?? 0.05;
  const fb = [], bumpQ = new Set(), bumpUp = opts.bump ? Math.max(1, Math.round(opts.bump / cell)) : 0, thr = opts.topo ? Math.max(0, Math.round((opts.thread ?? 0.1) / cell)) : 0;
  for (let k = prot; k < nz - prot; k++) for (let j = Math.max(gap, j0); j <= Math.min(j1, ny - 1 - up); j++) for (let i = prot; i < nx - prot; i++) {
    const q = i + nx * j + nxy * k;
    if (!T[q] || M[q - nx]) continue;
    let ok = true;
    for (let s = 2; s <= gap && ok; s++) if (M[q - nx * s]) ok = false;
    let bodyAt = 0;
    for (let s = 1; s <= up && ok; s++) if (!T[q + nx * s] && M[q + nx * s]) { bodyAt = s; break; }   // body directly above within 'up' = a skin step ...
    if (bodyAt && !(bumpUp && bodyAt <= bumpUp)) ok = false;   // ... r7 fix1 (opts.bump): unless it is a short lobe (<= bumpUp cells) hanging off an underside
    const sUp = bodyAt ? 0 : up;
    for (let s = 0; s <= sUp && ok; s++) for (let dk = -prot; dk <= prot && ok; dk++) for (let di = -prot; di <= prot; di++) { const w = q + nx * s + di + nxy * dk; if (M[w] && !T[w]) { ok = false; break; } }
    if (ok) { fb.push(q); if (bodyAt) bumpQ.add(q); }
  }
  // cluster the end voxels (|di|, |dk|, |dj| <= 1)
  const mark = new Map(); for (let n = 0; n < fb.length; n++) mark.set(fb[n], -1);
  const rnd = (a) => { let h = Math.imul((a + (opts.seed | 0) * 7919) | 0, 2654435761); h ^= h >>> 15; h = Math.imul(h, 2246822519); h ^= h >>> 13; return (h >>> 0) / 4294967296; };
  let ends = 0, cut = 0; const kept = [];
  for (const q0 of fb) {
    if (mark.get(q0) !== -1) continue;
    ends++;
    const list = [q0]; mark.set(q0, ends); let isBump = false;
    let imn = 1e9, imx = -1, jmn = 1e9, jmx = -1, kmn = 1e9, kmx = -1;
    for (let h = 0; h < list.length; h++) {
      const q = list[h], i = q % nx, j = ((q / nx) | 0) % ny, k = (q / nxy) | 0; if (bumpQ.has(q)) isBump = true;
      if (i < imn) imn = i; if (i > imx) imx = i; if (j < jmn) jmn = j; if (j > jmx) jmx = j; if (k < kmn) kmn = k; if (k > kmx) kmx = k;
      for (let dk = -1; dk <= 1; dk++) for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
        const w = q + di + nx * dj + nxy * dk; if (mark.get(w) === -1) { mark.set(w, ends); list.push(w); }
      }
    }
    const pr = opts.probe, pri = pr && Math.abs(g.ox + (imn + imx) * 0.5 * cell - pr[0]) < 0.3 && Math.abs(g.oy + jmn * cell - pr[1]) < 0.3 && Math.abs(g.oz + (kmn + kmx) * 0.5 * cell - pr[2]) < 0.3;
    if (pri) (opts.probeOut || (opts.probeOut = [])).push({ n: list.length, x: [g.ox + imn * cell, g.ox + imx * cell], y: [g.oy + jmn * cell, g.oy + jmx * cell], z: [g.oz + kmn * cell, g.oz + kmx * cell] });
    if (imx - imn + 1 > maxW || kmx - kmn + 1 > maxW || jmx - jmn > 3 || list.length < minA) continue;
    // the end must hang in OPEN space: at its lowest level, the (2*3+1)^2 cells around it are mostly air (a finger in front of
    // a recessed wall), not a thin skin over a hollow / a slot (cutting those opened new holes in a7 tests)
    let sol = 0, tot = 0;
    for (let k = kmn - 3; k <= kmx + 3; k++) for (let i = imn - 3; i <= imx + 3; i++) {
      if (i < 0 || k < 0 || i >= nx || k >= nz) continue;
      const q = i + nx * jmn + nxy * k; tot++; if (M[q] && mark.get(q) !== ends) sol++;
    }
    if (pri) opts.probeOut[opts.probeOut.length - 1].solid = +(sol / tot).toFixed(2);
    if (sol > (opts.maxSolid ?? 0.25) * tot) continue;
    // r7 fix3 (verifier r7v_rt_2 R3a: the hillRockClose left finger kept 'two rounded lobes'): the end cluster is the narrow
    // TIP (1x2 cells there) and the plane only cut its own columns +-1, so the wider finger above kept its sides, which hung
    // on below the cut as two rounded lobes. opts.ext = lateral cells: the cut footprint is now the whole THIN cross-section
    // connected to the tip inside the cut band (26-connected flood over T, |di|, |dk| <= ext of the tip) - one planar cut
    let ext = null;
    if (opts.ext > 0 && !isBump) {
      const E = opts.ext, free = new Map(), ci = (imn + imx) >> 1, ck = (kmn + kmx) >> 1, jb = Math.min(ny - 1, jmn + Math.ceil(cutH / cell) + 2), seen = new Set(list), st = list.slice();
      while (st.length) {
        const q = st.pop();
        for (let dk = -1; dk <= 1; dk++) for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
          const w = q + di + nx * dj + nxy * dk; if (seen.has(w) || w < 0 || w >= N || !T[w]) continue;
          const i = w % nx, j = ((w / nx) | 0) % ny, k = (w / nxy) | 0;
          if (j < jmn || j > jb || Math.abs(i - ci) > E || Math.abs(k - ck) > E) continue;
          // only columns that hang free (air for gap cells under the end level): a thin wall that goes on downward behind the
          // finger is never cut (fx3 A: a window opened through one under the hillRockClose finger)
          const cs = i + nx * k; let fr = free.get(cs);
          if (fr === undefined) { fr = true; for (let jj = Math.max(0, jmn - gap); jj < jmn && fr; jj++) if (M[i + nx * jj + nxy * k]) fr = false; free.set(cs, fr); }
          if (!fr) continue;
          seen.add(w); st.push(w);
        }
      }
      ext = new Set(); for (const q of seen) { const i = q % nx, k = (q / nxy) | 0; ext.add(i + nx * k); }
    }
    if (cov) {   // top-down invariance (see opts.cov above)
      const jlo = jmn - 2 - thr, jhi = Math.min(ny - 1, jmn + Math.ceil((isBump ? (jmx - jmn + 1.5) * cell : cutH) / cell) + 2), Bc = isBump && cov[3] ? cov[3] : null, L = (Bc ? Bc[0] : cov[0]) + 1, V = Bc ? Bc[1] : cov[1], Ri = Bc ? Bc[2] : cov[2] ?? 3;   // cov[3]: a looser rule for underside lobes
      const covOK = (imn, imx, kmn, kmx) => {
        for (let k = Math.max(0, kmn - L); k <= Math.min(nz - 1, kmx + L); k++) for (let i = Math.max(0, imn - L); i <= Math.min(nx - 1, imx + L); i++) {
          const t = top[i + nx * k]; if (t >= 0 && t <= jhi + V && t >= jlo - V) return false;
          if (t < jlo - V && i >= imn - Ri && i <= imx + Ri && k >= kmn - Ri && k <= kmx + Ri) return false;   // open sky over the end / its sides
        }
        return true;
      };
      // r7 fix3: the whole cross-section if it passes the cover rule, else the tip footprint as before (never fewer cuts)
      let covered = false;
      if (ext) { let a = imn, b = imx, c = kmn, e = kmx; for (const s of ext) { const i = s % nx, k = (s / nx) | 0; if (i < a) a = i; if (i > b) b = i; if (k < c) c = k; if (k > e) e = k; }
        if (covOK(a, b, c, e)) { covered = true; imn = a; imx = b; kmn = c; kmx = e; } else ext = null; }
      if (!covered) covered = covOK(imn, imx, kmn, kmx);
      if (pri) opts.probeOut[opts.probeOut.length - 1].covered = covered;
      if (!covered) continue;
    }
    if (ext && !cov) for (const s of ext) { const i = s % nx, k = (s / nx) | 0; if (i < imn) imn = i; if (i > imx) imx = i; if (k < kmn) kmn = k; if (k > kmx) kmx = k; }
    kept.push({ id: ends, imn, imx, jmn, jmx, kmn, kmx, n: list.length, bump: isBump, ext });
  }
  const boxes = [];
  for (const K of kept) {
    const cH = K.bump ? (K.jmx - K.jmn + 1.5) * cell : cutH;   // a lobe: flush with the underside it hangs from (the body is never cut)
    const yCut0 = g.oy + K.jmn * cell + cH;
    const cx = g.ox + (K.imn + K.imx) * 0.5 * cell, cz = g.oz + (K.kmn + K.kmx) * 0.5 * cell;
    const ang = rnd(K.id * 3 + 1) * 6.2832, tl = (opts.tilt ?? 0.55) + 0.4 * rnd(K.id * 3 + 2), tx = Math.cos(ang) * tl, tz = Math.sin(ang) * tl, inv = 1 / Math.hypot(1, tl);
    // only the rib end itself: its own columns (+1 cell) and at most 2 cells above the plane's centre height
    const D = 1, jTop = Math.min(ny - 1, K.jmn + Math.ceil(cH / cell) + 2);
    boxes.push([g.ox + (K.imn - D - 1) * cell, g.oy + (K.jmn - 3 - thr) * cell, g.oz + (K.kmn - D - 1) * cell, g.ox + (K.imx + D + 1) * cell, g.oy + (jTop + 1) * cell + 0.6 * cutH, g.oz + (K.kmx + D + 1) * cell]);
    for (let k = Math.max(0, K.kmn - D); k <= Math.min(nz - 1, K.kmx + D); k++) for (let i = Math.max(0, K.imn - D); i <= Math.min(nx - 1, K.imx + D); i++) {
      if (K.ext && !K.ext.has(i + nx * k) && !K.ext.has(i - 1 + nx * k) && !K.ext.has(i + 1 + nx * k) && !K.ext.has(i + nx * (k - 1)) && !K.ext.has(i + nx * (k + 1))) continue;   // r7 fix3: the cross-section's columns +1
      const x = g.ox + i * cell, z = g.oz + k * cell;
      const yc = yCut0 + tx * (x - cx) + tz * (z - cz) + 0.004 * (rnd((i * 73856093) ^ (k * 19349663)) - 0.5);
      for (let j = Math.max(0, K.jmn - 2 - thr); j <= jTop; j++) {
        const y = g.oy + j * cell; if (y >= yc) continue;
        const q = i + nx * j + nxy * k;
        if (M[q] && !T[q]) continue;   // never the body
        if (j < K.jmn - (opts.keepBelow === false ? 2 : 0)) {   // r7 fix1: below the end only the raw-only thread goes (solid in the raw field, air in the topology field)
          // r7 fix2: from jmn down (not jmn - 2): the fix-1 rule also cut THIN topology-solid voxels of the stone underneath
          // at jmn-2 / jmn-1, truncating its bump flat = a pale up-facing scar under the hillRockClose right lobe (?rkpsc=0 old)
          if (M[q] || d[q] >= 0) continue;
          d[q] = 0.6 * cell; cut++; continue;
        }
        const v = (yc - y) * inv;
        if (v > d[q]) { if (d[q] < 0) cut++; d[q] = v; }
      }
    }
  }
  return { ends, kept: kept.length, cut, R, ms: Date.now() - t0, boxes, probeOut: opts.probeOut, list: kept.map((K) => [+(g.ox + (K.imn + K.imx) * 0.5 * cell).toFixed(2), +(g.oy + K.jmn * cell).toFixed(2), +(g.oz + (K.kmn + K.kmx) * 0.5 * cell).toFixed(2), K.imx - K.imn + 1, K.kmx - K.kmn + 1, K.n]) };
}

// ----------------------------------------------------------------------------- SDF helpers
export const smin = (a, b, k) => { const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.min(a, b) - h * h * k * 0.25; };
export const smax = (a, b, k) => { const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.max(a, b) + h * h * k * 0.25; };
/** iq ellipsoid (approximate, good near the surface). */
export function sdEllipsoid(px, py, pz, rx, ry, rz) {
  const k0 = Math.hypot(px / rx, py / ry, pz / rz);
  const k1 = Math.hypot(px / (rx * rx), py / (ry * ry), pz / (rz * rz));
  return k1 > 1e-9 ? k0 * (k0 - 1) / k1 : -Math.min(rx, ry, rz);
}
export function sdRoundBox(px, py, pz, bx, by, bz, r) {
  const qx = Math.abs(px) - bx + r, qy = Math.abs(py) - by + r, qz = Math.abs(pz) - bz + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qy, qz), 0) - r;
}
export function sdCapsule(px, py, pz, ax, ay, az, bx, by, bz, r) {
  const pax = px - ax, pay = py - ay, paz = pz - az, bax = bx - ax, bay = by - ay, baz = bz - az;
  const hh = Math.max(0, Math.min(1, (pax * bax + pay * bay + paz * baz) / (bax * bax + bay * bay + baz * baz)));
  return Math.hypot(pax - bax * hh, pay - bay * hh, paz - baz * hh) - r;
}
/** Rotation matrix (row-major 3x3) from yaw (Y), pitch (X), roll (Z). */
export function rotMat(yaw, pitch, roll) {
  const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch), cr = Math.cos(roll), sr = Math.sin(roll);
  // R = Ry * Rx * Rz
  return [
    cy * cr + sy * sp * sr, -cy * sr + sy * sp * cr, sy * cp,
    cp * sr, cp * cr, -sp,
    -sy * cr + cy * sp * sr, sy * sr + cy * sp * cr, cy * cp,
  ];
}
/** Apply transpose(R) (world->local) to a vector. */
export function toLocal(R, x, y, z) {
  return [R[0] * x + R[3] * y + R[6] * z, R[1] * x + R[4] * y + R[7] * z, R[2] * x + R[5] * y + R[8] * z];
}
