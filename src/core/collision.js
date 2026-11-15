// First-person collision world.  Modules register:
//   ctx.collision.addWalkable(object3D)   – floors, steps, terrain, bridges, paving (raycast DOWN for ground height)
//   ctx.collision.addObstacle(object3D)   – walls, columns, furniture bodies, rocks, rails, trunks
//   ctx.collision.addBox(min[3], max[3])  – cheap invisible blocker (world AABB)
//   ctx.collision.addCylinder(x, z, r, y0, y1) – cheap invisible post/trunk blocker
// After all modules build, finalize() bakes world-space geometry into two BVHs.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { MeshBVH } from 'three-mesh-bvh';
import { WATER_Y } from '../layout.js';

const _m = new THREE.Matrix4();

function collectWorldGeometry(root, out) {
  root.updateWorldMatrix(true, true);
  root.traverse((o) => {
    if (!o.isMesh || !o.geometry || !o.geometry.attributes.position) return;
    const base = o.geometry;
    const g0 = new THREE.BufferGeometry();
    g0.setAttribute('position', base.attributes.position.clone());
    if (base.index) g0.setIndex(base.index.clone()); else g0.setIndex(null);
    if (o.isInstancedMesh) {
      for (let i = 0; i < o.count; i++) {
        o.getMatrixAt(i, _m);
        const g = g0.clone(); g.applyMatrix4(_m.clone().premultiply(o.matrixWorld));
        out.push(g.index !== null ? g.toNonIndexed() : g);
      }
    } else {
      g0.applyMatrix4(o.matrixWorld);
      out.push(g0.index !== null ? g0.toNonIndexed() : g0);
    }
  });
}

export class Collision {
  constructor() {
    this.walkSrc = []; this.obstSrc = [];
    this.walkBVH = null; this.obstBVH = null;
    this.walkMesh = null; this.obstMesh = null;
    this.raycaster = new THREE.Raycaster();
    this.raycaster.firstHitOnly = true;
  }
  addWalkable(obj) { this.walkSrc.push(obj); }
  addObstacle(obj) { this.obstSrc.push(obj); }
  addBox(min, max) {
    const g = new THREE.BoxGeometry(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
    g.translate((min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2);
    this.obstSrc.push(new THREE.Mesh(g));
  }
  addCylinder(x, z, r, y0, y1) {
    const g = new THREE.CylinderGeometry(r, r, y1 - y0, 10, 1);
    g.translate(x, (y0 + y1) / 2, z);
    this.obstSrc.push(new THREE.Mesh(g));
  }

  finalize() {
    const bake = (src) => {
      const geos = [];
      for (const o of src) collectWorldGeometry(o, geos);
      if (!geos.length) return null;
      const merged = mergeGeometries(geos, false);
      geos.forEach((g) => g.dispose());
      merged.boundsTree = new MeshBVH(merged);
      const mesh = new THREE.Mesh(merged, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
      mesh.raycast = function (raycaster, intersects) { // BVH raycast
        const hit = merged.boundsTree.raycastFirst(raycaster.ray, THREE.DoubleSide);
        if (hit && hit.distance >= raycaster.near && hit.distance <= raycaster.far) { hit.object = mesh; intersects.push(hit); }
      };
      return mesh;
    };
    this.walkMesh = bake(this.walkSrc);
    this.obstMesh = bake(this.obstSrc);
    this.walkSrc = []; this.obstSrc = [];
    return { walkTris: this.walkMesh ? this.walkMesh.geometry.attributes.position.count / 3 : 0, obstTris: this.obstMesh ? this.obstMesh.geometry.attributes.position.count / 3 : 0 };
  }

  /** Highest walkable surface below (x, fromY, z) within maxDrop, or null. */
  groundAt(x, z, fromY, maxDrop = 3) {
    if (!this.walkMesh) return null;
    const rc = this.raycaster;
    rc.set(new THREE.Vector3(x, fromY, z), new THREE.Vector3(0, -1, 0));
    rc.near = 0; rc.far = maxDrop + 0.01;
    const hits = []; this.walkMesh.raycast(rc, hits);
    return hits.length ? fromY - hits[0].distance : null;
  }

  /** Horizontal probe: distance & normal of first obstacle hit, or null. */
  probe(origin, dir, maxDist) {
    if (!this.obstMesh) return null;
    const rc = this.raycaster;
    rc.set(origin, dir); rc.near = 0; rc.far = maxDist;
    const hits = []; this.obstMesh.raycast(rc, hits);
    if (!hits.length) return null;
    const h = hits[0];
    const n = h.face ? h.face.normal.clone() : dir.clone().negate();
    return { distance: h.distance, normal: n };
  }
}

// ----------------------------------------------------------------------------- walker
const RADIUS = 0.26, EYE = 1.58, STEP = 0.36;
const _d = new THREE.Vector3(), _o = new THREE.Vector3();
/**
 * Move a first-person body. pos = feet position (mutated). wish = desired XZ delta.
 * Returns true if moved.
 */
/** Push the body out of obstacles it overlaps (spawned inside a rail / furniture box). */
export function depenetrate(col, pos) {
  let px = 0, pz = 0;
  for (const hy of [0.45, 0.95, 1.5]) {
    for (let k = 0; k < 8; k++) {
      const a = k * Math.PI / 4;
      _d.set(Math.cos(a), 0, Math.sin(a)); _o.set(pos.x, pos.y + hy, pos.z);
      const h = col.probe(_o, _d, RADIUS);
      if (h) { const pen = RADIUS - h.distance; px -= _d.x * pen; pz -= _d.z * pen; }
    }
  }
  const L = Math.hypot(px, pz);
  if (L > 1e-4) { const s = Math.min(L, 0.04) / L; pos.x += px * s; pos.z += pz * s; }
}
export function walk(col, pos, wish) {
  let dx = wish.x, dz = wish.z;
  depenetrate(col, pos);
  const len0 = Math.hypot(dx, dz);
  if (len0 < 1e-6) { settle(col, pos); return false; }
  // slide against obstacles (3 heights x 3 directions), two iterations
  for (let iter = 0; iter < 2; iter++) {
    const len = Math.hypot(dx, dz); if (len < 1e-6) break;
    const nx = dx / len, nz = dz / len;
    let blocked = null, best = Infinity;
    for (const hy of [0.45, 0.95, 1.5]) {
      for (const a of [0, 0.6, -0.6]) {
        const c = Math.cos(a), s = Math.sin(a);
        _d.set(nx * c - nz * s, 0, nx * s + nz * c);
        _o.set(pos.x, pos.y + hy, pos.z);
        const reach = RADIUS + len * (a === 0 ? 1 : 0.6);
        const h = col.probe(_o, _d, reach + 0.02);
        if (h && h.distance < best) {
          const n = h.normal; n.y = 0;
          if (n.lengthSq() < 1e-4) continue;
          n.normalize(); if (n.x * nx + n.z * nz > 0) n.negate();
          best = h.distance; blocked = { n, dist: h.distance, reach };
        }
      }
    }
    if (!blocked) break;
    const n = blocked.n;
    const into = dx * n.x + dz * n.z;
    if (into < 0) { dx -= into * n.x; dz -= into * n.z; }
    const pen = blocked.reach - blocked.dist; // push out slightly
    if (pen > 0) { dx += n.x * Math.min(pen, 0.05) * 0.5; dz += n.z * Math.min(pen, 0.05) * 0.5; }
  }
  const nxp = pos.x + dx, nzp = pos.z + dz;
  const g = col.groundAt(nxp, nzp, pos.y + STEP + 0.02, STEP + 2.5);
  if (g === null) return false;               // no ground (void / out of bounds)
  if (g > pos.y + STEP) return false;         // too high a step
  if (g < WATER_Y + 0.02) return false;       // never walk into the pond
  pos.x = nxp; pos.z = nzp;
  pos.y += (g - pos.y) * (g > pos.y ? 0.55 : 0.35);
  if (Math.abs(g - pos.y) < 0.005) pos.y = g;
  return true;
}
export function settle(col, pos) {
  const g = col.groundAt(pos.x, pos.z, pos.y + STEP, STEP + 3);
  if (g !== null) pos.y += (g - pos.y) * 0.4;
}
export const BODY = { RADIUS, EYE, STEP };
