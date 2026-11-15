// terrain/wear.js — r3b de-perfection of the ground where people really walk off the paving:
//  * trodden soil: the inside corners of path junctions (corners are cut), the soil band of the stepping-stone
//    paths and the ring round the stone table — compacted, bare (no moss), a little sunk (1.5-3 cm) so the
//    rain stands there;
//  * the paving-margin texture for the ground shader (R: distance to the nearest paving stone, B: trodden),
//    rasterised from the BUILT paving tops, so the wet / gritty margin hugs every irregular stone edge.
import * as THREE from 'three';
import { noise, distToPolyline, clamp, smoothstep } from '../../core/util.js';

/**
 * paths: preparePaths() list (with frames). blocked(x, z): paved / built-over (no soil there).
 * Returns { at(x, z) -> 0..1, adjust(x, z, h) -> h, blobs, bands }.
 */
export function makeTrodden(layout, paths, blocked, extraBands = []) {
  const blobs = [], bands = [];
  const onPaving = (x, z) => {
    for (const q of paths) {
      const pr = q.frame.project(x, z);
      if (pr.s >= -0.1 && pr.s <= q.frame.length + 0.1 && Math.abs(pr.u) < q.width / 2 + 0.15) return true;
    }
    return false;
  };
  // inside corners of junctions: walkers cut the corner across the soil
  for (const p of paths) {
    if (p.type === 'steps') continue;
    for (const end of [0, 1]) {
      const P = end ? p.pts[p.pts.length - 1] : p.pts[0];
      const Q = end ? p.pts[p.pts.length - 2] : p.pts[1];
      let dx = Q[0] - P[0], dz = Q[1] - P[1]; const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l;
      for (const q of paths) {
        if (q === p || q.type === 'steps') continue;
        const pr = q.frame.project(P[0], P[1]);
        if (pr.s < -0.3 || pr.s > q.frame.length + 0.3 || Math.abs(pr.u) > q.width / 2 + 0.4) continue;
        const f = q.frame.at(clamp(pr.s, 0, q.frame.length));
        for (const sg of [-1, 1]) {
          if (sg < 0 && pr.s < 0.5) continue;                       // q does not continue that way
          if (sg > 0 && pr.s > q.frame.length - 0.5) continue;
          const ex = f.tx * sg, ez = f.tz * sg;
          const ang = Math.acos(clamp(dx * ex + dz * ez, -1, 1));
          if (ang > 2.2 || ang < 0.3) continue;                     // only real inside corners (< ~125 deg)
          let bx = dx + ex, bz = dz + ez; const bl = Math.hypot(bx, bz) || 1; bx /= bl; bz /= bl;
          const off = (Math.max(p.width, q.width) / 2 + 0.22) / Math.sin(ang / 2);
          const x = P[0] + bx * off, z = P[1] + bz * off;
          if (blocked(x, z) || onPaving(x, z) || layout.shoreDistance(x, z) < 0.4) continue;
          blobs.push({ x, z, r: 0.42 + 0.3 * (1 - ang / 2.2), k: 1 });
        }
      }
    }
  }
  // stepping-stone paths: the soil round and between the stones is walked bare
  for (const p of paths) {
    if (p.type !== 'stepping') continue;
    const xs = p.pts.map((q) => q[0]), zs = p.pts.map((q) => q[1]), hw = p.width * 0.52;
    bands.push({ pts: p.pts, hw, k: 0.7, bb: [Math.min(...xs) - hw, Math.max(...xs) + hw, Math.min(...zs) - hw, Math.max(...zs) + hw] });
  }
  // r5 (art#22): informal bank walks (the open lawn by the 水榭 and the 曲桥: people walk along the water)
  for (const e of extraBands) {
    const xs = e.pts.map((q) => q[0]), zs = e.pts.map((q) => q[1]), hw = e.hw;
    bands.push({ pts: e.pts, hw, k: e.k ?? 0.7, bb: [Math.min(...xs) - hw, Math.max(...xs) + hw, Math.min(...zs) - hw, Math.max(...zs) + hw] });
  }
  const T = layout.ROCKS?.stoneTable;
  const ring = T ? { x: T.pos[0], z: T.pos[1], r0: 0.55, r1: 1.45 } : null;
  // cheap reject boxes (most of the garden is nowhere near a trodden spot)
  const boxes = [...blobs.map((b) => [b.x - b.r - 0.2, b.x + b.r + 0.2, b.z - b.r - 0.2, b.z + b.r + 0.2]), ...bands.map((b) => [b.bb[0] - 0.2, b.bb[1] + 0.2, b.bb[2] - 0.2, b.bb[3] + 0.2])];
  const T0 = layout.ROCKS?.stoneTable;
  if (T0) boxes.push([T0.pos[0] - 1.7, T0.pos[0] + 1.7, T0.pos[1] - 1.7, T0.pos[1] + 1.7]);
  const at = (x0, z0, withRing = true) => {
    let inBox = false;
    for (const b of boxes) if (x0 > b[0] && x0 < b[1] && z0 > b[2] && z0 < b[3]) { inBox = true; break; }
    if (!inBox) return 0;
    // domain warp: irregular, lobed outlines (never a drawn ellipse)
    const x = x0 + 0.16 * noise.noise2(x0 * 1.3 + 7.7, z0 * 1.3 - 2.9), z = z0 + 0.16 * noise.noise2(x0 * 1.3 - 4.4, z0 * 1.3 + 9.1);
    let t = 0;
    for (const b of blobs) {
      const d = Math.hypot(x - b.x, z - b.z);
      if (d < b.r) t = Math.max(t, b.k * smoothstep(b.r, b.r * 0.3, d));
    }
    for (const b of bands) {
      if (x < b.bb[0] || x > b.bb[1] || z < b.bb[2] || z > b.bb[3]) continue;
      const d = distToPolyline(x, z, b.pts);
      if (d < b.hw) t = Math.max(t, b.k * smoothstep(b.hw, b.hw * 0.35, d));
    }
    if (ring && withRing) {
      const d = Math.hypot(x - ring.x, z - ring.z);
      if (d > ring.r0 - 0.2 && d < ring.r1) t = Math.max(t, 0.85 * smoothstep(ring.r1, ring.r1 - 0.45, d) * smoothstep(ring.r0 - 0.2, ring.r0 + 0.15, d));
    }
    if (t <= 0) return 0;
    // irregular outline (never a drawn circle / ribbon)
    return clamp(t * (0.8 + 0.55 * noise.noise2(x * 2.2 + 3.7, z * 2.2 - 1.1)) - 0.08, 0, 1);
  };
  // compaction: trodden soil sits 1.5-3 cm lower than the turf round it (the rain stands there). Not the ring
  // round the stone table: rockery seats the stools on layout.groundHeight (they would float)
  const adjust = (x, z, h) => {
    const t = at(x, z, false);
    return t > 0 ? h - t * (0.018 + 0.014 * (0.5 + 0.5 * noise.noise2(x * 3.1 - 2.0, z * 3.1 + 5.0))) : h;
  };
  return { at, adjust, blobs, bands };
}

/**
 * Paving-margin texture over the garden tile from the paving top raster (TopRaster, cell c):
 * R = distance to the nearest paved cell (0..0.6 m), G = 0, B = trodden 0..1. RGBA8, mipmapped.
 * Returns { texture, bounds: Vector4(x0, z0, 1/W, 1/D) }.
 */
export function buildMarginTexture(ras, trodAt) {
  const nx = ras.nx, nz = ras.nz, N = nx * nz, c = ras.c;
  const D = new Float32Array(N);
  for (let k = 0; k < N; k++) D[k] = ras.h[k] > -50 ? 0 : 1e9;
  const S2 = Math.SQRT2;
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const k = j * nx + i; let d = D[k]; if (d === 0) continue;
    if (i > 0) d = Math.min(d, D[k - 1] + 1);
    if (j > 0) { d = Math.min(d, D[k - nx] + 1); if (i > 0) d = Math.min(d, D[k - nx - 1] + S2); if (i < nx - 1) d = Math.min(d, D[k - nx + 1] + S2); }
    D[k] = d;
  }
  for (let j = nz - 1; j >= 0; j--) for (let i = nx - 1; i >= 0; i--) {
    const k = j * nx + i; let d = D[k]; if (d === 0) continue;
    if (i < nx - 1) d = Math.min(d, D[k + 1] + 1);
    if (j < nz - 1) { d = Math.min(d, D[k + nx] + 1); if (i < nx - 1) d = Math.min(d, D[k + nx + 1] + S2); if (i > 0) d = Math.min(d, D[k + nx - 1] + S2); }
    D[k] = d;
  }
  const data = new Uint8Array(N * 4);
  for (let j = 0; j < nz; j++) {
    const z = ras.z0 + (j + 0.5) * c;
    for (let i = 0; i < nx; i++) {
      const k = j * nx + i, x = ras.x0 + (i + 0.5) * c;
      data[k * 4] = Math.round(clamp(D[k] * c / 0.6, 0, 1) * 255);
      data[k * 4 + 2] = Math.round(clamp(trodAt(x, z), 0, 1) * 255);
      data[k * 4 + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, nx, nz, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.magFilter = THREE.LinearFilter; tex.minFilter = THREE.LinearMipmapLinearFilter; tex.generateMipmaps = true;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return { texture: tex, bounds: new THREE.Vector4(ras.x0, ras.z0, 1 / (nx * c), 1 / (nz * c)) };
}
