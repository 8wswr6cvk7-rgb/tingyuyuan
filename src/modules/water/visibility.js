// Cheap CPU visibility estimates that decide whether a planar reflection is worth rendering.
//   * pondTiles: tight frustum test of the water against small boxes (the pond's bounding sphere is
//     so large that the camera is inside it from most of the garden, so three's culling never helps).
//   * planeCoverage: a grid of view rays intersected with a horizontal plane; a sample counts when the
//     hit is accepted (water / open wet ground within range) and, when the eye is under a roof, when a
//     BVH probe against the collision obstacles confirms the line of sight (doorways, windows).
import * as THREE from 'three';

export function createPondTiles(THREE_, field, waterY, tile = 3.0) {
  const boxes = [];
  for (let z = field.minZ; z < field.maxZ; z += tile) {
    for (let x = field.minX; x < field.maxX; x += tile) {
      let wet = false;
      for (let j = 0; j <= 6 && !wet; j++) for (let i = 0; i <= 6 && !wet; i++) {
        if (field.depthAt(x + (i / 6) * tile, z + (j / 6) * tile) > -0.02) wet = true;
      }
      if (wet) boxes.push(new THREE.Box3(new THREE.Vector3(x - 0.3, waterY - 0.7, z - 0.3), new THREE.Vector3(x + tile + 0.3, waterY + 0.25, z + tile + 0.3)));
    }
  }
  const frustum = new THREE.Frustum(), m = new THREE.Matrix4();
  return {
    boxes,
    /** number of water tiles intersecting the camera frustum */
    count(camera) {
      camera.updateMatrixWorld();
      m.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      frustum.setFromProjectionMatrix(m);
      let n = 0;
      for (const b of boxes) if (frustum.intersectsBox(b)) n++;
      return n;
    },
  };
}

const _o = new THREE.Vector3(), _d = new THREE.Vector3(), _p = new THREE.Vector3(), _inv = new THREE.Matrix4();
/**
 * Fraction of a GX x GY grid of screen samples whose view ray hits plane y=planeY within maxDist at an
 * accepted point. opts.accept(x, z) -> bool; opts.probe (ctx.collision) + opts.occlusion: verify line of
 * sight for accepted hits (max opts.maxProbes probes; early exit once opts.enough samples are visible).
 * Returns { cov, x0, x1, y0, y1 }: coverage fraction and the NDC rectangle of the visible samples.
 */
export function planeCoverage(camera, planeY, { gx = 20, gy = 12, maxDist = 60, accept, collision = null, occlusion = false, maxProbes = 40, enough = 1e9, out = null } = {}) {
  const res = out || { cov: 0, x0: 1, x1: -1, y0: 1, y1: -1 };
  res.cov = 0; res.x0 = 1; res.x1 = -1; res.y0 = 1; res.y1 = -1;
  camera.updateMatrixWorld();
  _o.setFromMatrixPosition(camera.matrixWorld);
  const h = _o.y - planeY;
  if (h <= 0.01) return res;
  _inv.multiplyMatrices(camera.matrixWorld, camera.projectionMatrixInverse);
  let hits = 0, probes = 0, acc = 0;
  const total = gx * gy;
  // visit the samples in a scrambled order (stride coprime with the count) so probe budgets and the
  // early exit are spread over the whole screen instead of the bottom rows
  let stride = 97; while (gcd(stride, total) !== 1) stride++;
  for (let k = 0, s = 0; k < total; k++, s = (s + stride) % total) {
    const i = s % gx, j = (s / gx) | 0;
    {
      const ny = -1 + (2 * j + 1) / gy;
      const nx = -1 + (2 * i + 1) / gx;
      _p.set(nx, ny, 0.5).applyMatrix4(_inv);
      _d.subVectors(_p, _o);
      if (_d.y >= -1e-4) continue;
      _d.normalize();
      const t = -h / _d.y;
      if (t > maxDist) continue;
      const x = _o.x + _d.x * t, z = _o.z + _d.z * t;
      if (accept && !accept(x, z, t)) continue;
      acc++;
      let counted = true;
      if (occlusion && collision) {
        if (probes >= maxProbes) counted = false;  // budget spent: extrapolate the ratio below, but keep it in the rectangle
        else {
          probes++;
          const hit = collision.probe(_o, _d, Math.max(0.1, t - 0.25));
          if (hit) continue;
        }
      }
      if (counted) hits++;
      // screen rectangle (NDC) of the visible samples, grown by one grid cell
      if (nx - 1 / gx < res.x0) res.x0 = nx - 1 / gx;
      if (nx + 1 / gx > res.x1) res.x1 = nx + 1 / gx;
      if (ny - 1 / gy < res.y0) res.y0 = ny - 1 / gy;
      if (ny + 1 / gy > res.y1) res.y1 = ny + 1 / gy;
      if (counted && hits >= enough) { res.cov = hits / total; return res; }
    }
  }
  res.cov = (occlusion && collision) ? (probes ? (acc / total) * (hits / probes) : 0) : hits / total;
  return res;
}

function gcd(a, b) { while (b) { const t = a % b; a = b; b = t; } return a; }
