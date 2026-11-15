// DEBUG ONLY (?irshell=1): a crude stand-in for the hall walls/floor/roof so the rooms can be
// lit and judged before hall_frame / hall_joinery exist. Never built in normal runs.
import * as THREE from 'three';
import { rboxMM } from './kit.js';

export function buildDebugShell(ctx, root) {
  const H = ctx.layout.HALL; const g = new THREE.Group(); g.name = 'ir_debug_shell';
  g.position.set(H.center[0], H.floorY, H.center[1]);
  const wall = ctx.mats.get('plaster_interior'), floor = ctx.mats.get('floor_tile'), wood = ctx.mats.get('wood_frame');
  const add = (geo, m) => { const mesh = new THREE.Mesh(geo, m); g.add(mesh); return mesh; };
  const box = (x0, y0, z0, x1, y1, z1, m) => add(rboxMM(x0, y0, z0, x1, y1, z1, { r: 0 }), m);
  box(-6.4, -0.45, -4.9, 6.4, 0, 5.2, floor);
  for (const s of [-1, 1]) box(s * 5.66, 0, -4.2, s * 6.04, 4.2, 4.2, wall);              // gables
  // rear wall with windows at ±4.05
  const rw = (x0, x1) => box(x0, 0, -4.36, x1, 3.9, -4.04, wall);
  rw(-5.7, -4.8); rw(-3.3, -0.6); rw(0.6, 3.3); rw(4.8, 5.7);
  for (const s of [-1, 1]) { box(s * 4.8, 0, -4.36, s * 3.3, 0.95, -4.04, wall); box(s * 4.8, 2.35, -4.36, s * 3.3, 3.9, -4.04, wall); }
  // front: sill walls under windows + head walls; doors open in the middle bay
  for (const s of [-1, 1]) { box(s * 2.25, 0, 2.66, s * 5.85, 0.55, 2.94, wall); box(s * 2.25, 3.0, 2.7, s * 5.85, 3.9, 2.9, wood); }
  // partitions at xr ±2.25 with openings
  box(2.18, 0, -2.8, 2.32, 3.6, 0.1, wood); box(2.18, 2.4, 0.1, 2.32, 3.6, 2.3, wood); box(2.18, 0, 2.3, 2.32, 3.6, 2.8, wood);
  box(2.18, 2.3, -4.0, 2.32, 3.6, -3.05, wood); box(2.18, 0, -3.05, 2.32, 3.6, -2.8, wood);
  box(-2.32, 0, -4.04, -2.18, 3.6, 0.4, wood); box(-2.32, 2.7, 0.4, -2.18, 3.6, 1.6, wood); box(-2.32, 0, 1.6, -2.18, 3.6, 2.8, wood);
  // roof / ceiling slab
  box(-6.2, 3.9, -4.6, 6.2, 4.1, 5.4, wood);
  g.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  ctx.markInterior(g);
  root.add(g);
  void THREE;
}
