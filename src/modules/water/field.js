// Pond field: baked at load time over the pond bounds.
//   depth = WATER_Y - groundHeight(x,z)   (metres of water; <0 = dry bank)
//   sd    = signed distance to the POND shoreline polygon (negative = inside)
// Uploaded as a half-float RGBA DataTexture (R depth, G sd, B smoothed depth for koi steering, A signed distance to
// the real waterline (+ in the water) for the scum line / shore band)
// and kept on the CPU for queries (isWater, koi/leaf steering).
import { signedDistPolygon } from '../../core/util.js';

export function bakePondField(THREE, layout, { res = 0.1, margin = 0.8 } = {}) {
  const P = layout.POND, WY = layout.WATER_Y;
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const [x, z] of P) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z); }
  minX -= margin; minZ -= margin; maxX += margin; maxZ += margin;
  const nx = Math.ceil((maxX - minX) / res), nz = Math.ceil((maxZ - minZ) / res);
  const sizeX = nx * res, sizeZ = nz * res;
  const depth = new Float32Array(nx * nz), sd = new Float32Array(nx * nz);
  for (let j = 0; j < nz; j++) {
    const z = minZ + (j + 0.5) * res;
    for (let i = 0; i < nx; i++) {
      const x = minX + (i + 0.5) * res;
      const k = j * nx + i;
      const d = signedDistPolygon(x, z, P);
      sd[k] = d;
      depth[k] = d < 0.6 ? WY - layout.groundHeight(x, z) : WY + 0.1;
    }
  }
  // smoothed depth (box blur radius ~0.6 m) -> gentle gradients for koi steering
  const rad = Math.max(1, Math.round(0.6 / res));
  const tmp = new Float32Array(nx * nz), smooth = new Float32Array(nx * nz);
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    let s = 0, n = 0;
    for (let d = -rad; d <= rad; d++) { const ii = Math.min(nx - 1, Math.max(0, i + d)); s += depth[j * nx + ii]; n++; }
    tmp[j * nx + i] = s / n;
  }
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    let s = 0, n = 0;
    for (let d = -rad; d <= rad; d++) { const jj = Math.min(nz - 1, Math.max(0, j + d)); s += tmp[jj * nx + i]; n++; }
    smooth[j * nx + i] = s / n;
  }

  // A: signed horizontal distance (m) to the REAL waterline (depth = 0 contour of the terrain, not the POND polygon),
  // + in the water. Near the line: first-order depth / |grad depth| (smooth on beaches); further out: a chamfer
  // distance transform from the cells on the other side, minus half a cell (the line lies between cell centres).
  const wl = new Float32Array(nx * nz);
  {
    const INF = 1e9, dW = new Float32Array(nx * nz), dD = new Float32Array(nx * nz);
    for (let k = 0; k < nx * nz; k++) { dW[k] = depth[k] > 0 ? INF : 0; dD[k] = depth[k] > 0 ? 0 : INF; }
    const d1 = res, d2 = res * Math.SQRT2;
    const pass = (D) => {
      for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
        const k = j * nx + i; let v = D[k];
        if (i > 0) v = Math.min(v, D[k - 1] + d1);
        if (j > 0) { v = Math.min(v, D[k - nx] + d1); if (i > 0) v = Math.min(v, D[k - nx - 1] + d2); if (i < nx - 1) v = Math.min(v, D[k - nx + 1] + d2); }
        D[k] = v;
      }
      for (let j = nz - 1; j >= 0; j--) for (let i = nx - 1; i >= 0; i--) {
        const k = j * nx + i; let v = D[k];
        if (i < nx - 1) v = Math.min(v, D[k + 1] + d1);
        if (j < nz - 1) { v = Math.min(v, D[k + nx] + d1); if (i < nx - 1) v = Math.min(v, D[k + nx + 1] + d2); if (i > 0) v = Math.min(v, D[k + nx - 1] + d2); }
        D[k] = v;
      }
    };
    pass(dW); pass(dD);
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
      const k = j * nx + i;
      const gx = (depth[j * nx + Math.min(nx - 1, i + 1)] - depth[j * nx + Math.max(0, i - 1)]) / (2 * res);
      const gz = (depth[Math.min(nz - 1, j + 1) * nx + i] - depth[Math.max(0, j - 1) * nx + i]) / (2 * res);
      const lin = depth[k] / Math.max(Math.hypot(gx, gz), 0.08);
      const ch = depth[k] > 0 ? Math.max(0, dW[k] - 0.5 * res) : -Math.max(0, dD[k] - 0.5 * res);
      wl[k] = Math.max(-3, Math.min(3, Math.abs(lin) < Math.abs(ch) ? lin : ch));
    }
  }

  const half = new Uint16Array(nx * nz * 4);
  const toH = THREE.DataUtils.toHalfFloat;
  for (let k = 0; k < nx * nz; k++) {
    half[k * 4] = toH(depth[k]); half[k * 4 + 1] = toH(sd[k]); half[k * 4 + 2] = toH(smooth[k]); half[k * 4 + 3] = toH(wl[k]);
  }
  const tex = new THREE.DataTexture(half, nx, nz, THREE.RGBAFormat, THREE.HalfFloatType);
  tex.magFilter = THREE.LinearFilter; tex.minFilter = THREE.LinearFilter;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping; tex.generateMipmaps = false;
  tex.needsUpdate = true;

  const bilerp = (arr, x, z, outside) => {
    const fx = (x - minX) / res - 0.5, fz = (z - minZ) / res - 0.5;
    if (fx < 0 || fz < 0 || fx > nx - 1 || fz > nz - 1) return outside;
    const i0 = Math.floor(fx), j0 = Math.floor(fz), i1 = Math.min(nx - 1, i0 + 1), j1 = Math.min(nz - 1, j0 + 1);
    const tx = fx - i0, tz = fz - j0;
    const a = arr[j0 * nx + i0], b = arr[j0 * nx + i1], c = arr[j1 * nx + i0], d = arr[j1 * nx + i1];
    return (a * (1 - tx) + b * tx) * (1 - tz) + (c * (1 - tx) + d * tx) * tz;
  };
  return {
    texture: tex, bounds: new THREE.Vector4(minX, minZ, sizeX, sizeZ), nx, nz, res,
    minX, minZ, maxX: minX + sizeX, maxZ: minZ + sizeZ,
    depthAt: (x, z) => bilerp(depth, x, z, -1),
    sdAt: (x, z) => bilerp(sd, x, z, 10),
    /** signed distance (m) to the real waterline, + in the water */
    waterlineAt: (x, z) => bilerp(wl, x, z, -3),
    smoothDepthAt: (x, z) => bilerp(smooth, x, z, -1),
    /** gradient of the smoothed depth (points toward deeper water) */
    depthGrad(x, z, h = 0.3) {
      return [(bilerp(smooth, x + h, z, -1) - bilerp(smooth, x - h, z, -1)) / (2 * h), (bilerp(smooth, x, z + h, -1) - bilerp(smooth, x, z - h, -1)) / (2 * h)];
    },
  };
}

// Contact field (round 4): signed horizontal distance (m) at the water level to the nearest thing standing out of the
// water: the terrain waterline AND the rocks (rocks-only rain-occlusion channel, 3 cm texels), + over open water.
// Baked lazily once ctx.rainOcc exists, at `res` (default 4 cm) over the pond field bounds (same uv as tField).
// Used by the floating film (scum line hugs rock bases too) and by the shore band (wet band mask).
const CONTACT_FINE = (typeof location === 'undefined' ? '' : new URLSearchParams(location.search).get('watercontactfine')) !== '0';   // r7 s3 contact: DEFAULT ON since the G10 A/B (planner 11-11); ?watercontactfine=0 restores
export function bakeContactField(THREE, field, occ, waterY, { res = 0.04 } = {}) {
  if (CONTACT_FINE) return bakeContactFieldFine(THREE, field, occ, waterY, { res });
  const t0 = performance.now();
  const nx = Math.round((field.maxX - field.minX) / res), nz = Math.round((field.maxZ - field.minZ) / res);
  const rx = (field.maxX - field.minX) / nx, rz = (field.maxZ - field.minZ) / nz;
  const INF = 1e9, dW = new Float32Array(nx * nz), dD = new Float32Array(nx * nz);
  let rockCells = 0;
  for (let j = 0; j < nz; j++) {
    const z = field.minZ + (j + 0.5) * rz;
    for (let i = 0; i < nx; i++) {
      const x = field.minX + (i + 0.5) * rx, k = j * nx + i;
      let dry = field.depthAt(x, z) <= 0;
      if (!dry && occ && occ.rockHeightAt(x, z) > waterY + 0.003) { dry = true; rockCells++; }
      dW[k] = dry ? 0 : INF; dD[k] = dry ? INF : 0;
    }
  }
  const d1 = (rx + rz) / 2, d2 = d1 * Math.SQRT2;
  const pass = (D) => {
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
      const k = j * nx + i; let v = D[k];
      if (i > 0) v = Math.min(v, D[k - 1] + d1);
      if (j > 0) { v = Math.min(v, D[k - nx] + d1); if (i > 0) v = Math.min(v, D[k - nx - 1] + d2); if (i < nx - 1) v = Math.min(v, D[k - nx + 1] + d2); }
      D[k] = v;
    }
    for (let j = nz - 1; j >= 0; j--) for (let i = nx - 1; i >= 0; i--) {
      const k = j * nx + i; let v = D[k];
      if (i < nx - 1) v = Math.min(v, D[k + 1] + d1);
      if (j < nz - 1) { v = Math.min(v, D[k + nx] + d1); if (i < nx - 1) v = Math.min(v, D[k + nx + 1] + d2); if (i > 0) v = Math.min(v, D[k + nx - 1] + d2); }
      D[k] = v;
    }
  };
  pass(dW); pass(dD);
  const dist = new Float32Array(nx * nz);
  const half = new Uint16Array(nx * nz);
  const toH = THREE.DataUtils.toHalfFloat;
  for (let k = 0; k < nx * nz; k++) {
    const v = dW[k] > 0 ? Math.max(0, dW[k] - 0.5 * d1) : -Math.max(0, dD[k] - 0.5 * d1);
    dist[k] = Math.max(-3, Math.min(3, v));
    half[k] = toH(dist[k]);
  }
  const tex = new THREE.DataTexture(half, nx, nz, THREE.RedFormat, THREE.HalfFloatType);
  tex.magFilter = THREE.LinearFilter; tex.minFilter = THREE.LinearFilter;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping; tex.generateMipmaps = false;
  tex.needsUpdate = true;
  const at = (x, z) => {
    const fx = (x - field.minX) / rx - 0.5, fz = (z - field.minZ) / rz - 0.5;
    if (fx < 0 || fz < 0 || fx > nx - 1 || fz > nz - 1) return -3;
    const i0 = Math.floor(fx), j0 = Math.floor(fz), i1 = Math.min(nx - 1, i0 + 1), j1 = Math.min(nz - 1, j0 + 1), tx = fx - i0, tz = fz - j0;
    return (dist[j0 * nx + i0] * (1 - tx) + dist[j0 * nx + i1] * tx) * (1 - tz) + (dist[j1 * nx + i0] * (1 - tx) + dist[j1 * nx + i1] * tx) * tz;
  };
  return { texture: tex, nx, nz, res: d1, rockCells, ms: performance.now() - t0, distAt: at };
}

// Sub-cell contact field (planner 11-11 'zigzag at the stones' water line'; ?watercontactfine=1 today, the default after the flip;
// ?watercontactfine=0 = the bake above). Owner since 11-11: r7_s3_contact (planner assignment; r7_s3_water finished).
// Same texture size / uv / units / clamp as bakeContactField; only the contour position is exact (~0.5 cm) instead of
// following the 4 cm cell centres, so the scum line, the shore band zone and the stranded leaves follow the real outline.
function bakeContactFieldFine(THREE, field, occ, waterY, { res = 0.04 } = {}) {
  const t0 = performance.now();
  const nx = Math.round((field.maxX - field.minX) / res), nz = Math.round((field.maxZ - field.minZ) / res);
  const rx = (field.maxX - field.minX) / nx, rz = (field.maxZ - field.minZ) / nz;
  const INF = 1e9, dW = new Float32Array(nx * nz), dD = new Float32Array(nx * nz), dry = new Uint8Array(nx * nz);
  // continuous dryness: terrain depth (bilinear in the pond field) or the rocks-only height, bilinear over the 3 cm texels
  // of a clamped step (+-1 cm around waterY + 3 mm) so its zero level runs between texel centres, not along their edges
  const B = occ && occ.bounds, ow = occ && occ.width, oh = occ && occ.height;
  const tx = B ? B.sizeX / ow : 1, tz = B ? B.sizeZ / oh : 1;
  const q = (x, z) => { const h = occ.rockHeightAt(x, z); return h < -50 ? -1 : Math.max(-1, Math.min(1, (h - waterY - 0.003) / 0.01)); };
  const rockQ = (x, z) => {
    const fx = (x - B.minX) / tx - 0.5, fz = (z - B.minZ) / tz - 0.5, i0 = Math.floor(fx), j0 = Math.floor(fz), ax = fx - i0, az = fz - j0;
    const x0 = B.minX + (i0 + 0.5) * tx, x1 = x0 + tx, z0 = B.minZ + (j0 + 0.5) * tz, z1 = z0 + tz;
    return (q(x0, z0) * (1 - ax) + q(x1, z0) * ax) * (1 - az) + (q(x0, z1) * (1 - ax) + q(x1, z1) * ax) * az;
  };
  // + a 2-texel tent (4 bilinear taps half a texel apart): the raster's 3 cm corners round off instead of staying 45 deg chamfers
  const rockT = (x, z) => 0.25 * (rockQ(x - 0.5 * tx, z - 0.5 * tz) + rockQ(x + 0.5 * tx, z - 0.5 * tz) + rockQ(x - 0.5 * tx, z + 0.5 * tz) + rockQ(x + 0.5 * tx, z + 0.5 * tz));
  const isDry = occ && B && ow ? (x, z) => field.depthAt(x, z) <= 0 || rockT(x, z) > 0 : (x, z) => field.depthAt(x, z) <= 0;
  let rockCells = 0;
  for (let j = 0; j < nz; j++) {
    const z = field.minZ + (j + 0.5) * rz;
    for (let i = 0; i < nx; i++) {
      const x = field.minX + (i + 0.5) * rx, k = j * nx + i;
      const t = field.depthAt(x, z) <= 0, d = t || isDry(x, z);
      if (d && !t) rockCells++;
      dry[k] = d ? 1 : 0;
      dW[k] = d ? 0 : INF; dD[k] = d ? INF : 0;
    }
  }
  // cells next to the contour: exact distance from the centre to the nearest 1 cm sample of the other class (3x3 block)
  const SUB = 6, hs = 1.5 * rx / SUB, hz = 1.5 * rz / SUB;
  const offs = [];
  for (let b = 0; b < SUB * 2; b++) for (let a = 0; a < SUB * 2; a++) { const ox = -1.5 * rx + (a + 0.5) * hs, oz = -1.5 * rz + (b + 0.5) * hz; offs.push([ox, oz, ox * ox + oz * oz]); }
  offs.sort((p, q) => p[2] - q[2]);
  const OFF = new Float64Array(offs.flat());
  let edge = 0;
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const k = j * nx + i, c = dry[k];
    let mixed = false;
    for (let b = -1; b <= 1 && !mixed; b++) for (let a = -1; a <= 1; a++) {
      const ii = i + a, jj = j + b; if (ii < 0 || jj < 0 || ii >= nx || jj >= nz) continue;
      if (dry[jj * nx + ii] !== c) { mixed = true; break; }
    }
    if (!mixed) continue;
    edge++;
    const cx = field.minX + (i + 0.5) * rx, cz = field.minZ + (j + 0.5) * rz;
    let best = INF;
    for (let t = 0; t < OFF.length; t += 3) if ((isDry(cx + OFF[t], cz + OFF[t + 1]) ? 1 : 0) !== c) { best = OFF[t + 2]; break; }   // nearest first
    const dm = best < INF ? Math.max(0, Math.sqrt(best) - 0.5 * Math.hypot(hs, hz) * 0.7071) : 1.5 * rx;
    if (c) dD[k] = dm; else dW[k] = dm;
  }
  const d1 = (rx + rz) / 2, d2 = d1 * Math.SQRT2;
  const pass = (D) => {
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
      const k = j * nx + i; let v = D[k];
      if (i > 0) v = Math.min(v, D[k - 1] + d1);
      if (j > 0) { v = Math.min(v, D[k - nx] + d1); if (i > 0) v = Math.min(v, D[k - nx - 1] + d2); if (i < nx - 1) v = Math.min(v, D[k - nx + 1] + d2); }
      D[k] = v;
    }
    for (let j = nz - 1; j >= 0; j--) for (let i = nx - 1; i >= 0; i--) {
      const k = j * nx + i; let v = D[k];
      if (i < nx - 1) v = Math.min(v, D[k + 1] + d1);
      if (j < nz - 1) { v = Math.min(v, D[k + nx] + d1); if (i < nx - 1) v = Math.min(v, D[k + nx + 1] + d2); if (i > 0) v = Math.min(v, D[k + nx - 1] + d2); }
      D[k] = v;
    }
  };
  pass(dW); pass(dD);
  const dist = new Float32Array(nx * nz);
  const half = new Uint16Array(nx * nz);
  const toH = THREE.DataUtils.toHalfFloat;
  for (let k = 0; k < nx * nz; k++) {
    const v = dry[k] ? -dD[k] : dW[k];
    dist[k] = Math.max(-3, Math.min(3, v));
    half[k] = toH(dist[k]);
  }
  const tex = new THREE.DataTexture(half, nx, nz, THREE.RedFormat, THREE.HalfFloatType);
  tex.magFilter = THREE.LinearFilter; tex.minFilter = THREE.LinearFilter;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping; tex.generateMipmaps = false;
  tex.needsUpdate = true;
  const at = (x, z) => {
    const fx = (x - field.minX) / rx - 0.5, fz = (z - field.minZ) / rz - 0.5;
    if (fx < 0 || fz < 0 || fx > nx - 1 || fz > nz - 1) return -3;
    const i0 = Math.floor(fx), j0 = Math.floor(fz), i1 = Math.min(nx - 1, i0 + 1), j1 = Math.min(nz - 1, j0 + 1), ax = fx - i0, az = fz - j0;
    return (dist[j0 * nx + i0] * (1 - ax) + dist[j0 * nx + i1] * ax) * (1 - az) + (dist[j1 * nx + i0] * (1 - ax) + dist[j1 * nx + i1] * ax) * az;
  };
  return { texture: tex, nx, nz, res: d1, rockCells, edgeCells: edge, fine: true, ms: performance.now() - t0, distAt: at };
}
