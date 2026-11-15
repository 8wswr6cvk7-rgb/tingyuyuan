// DEBUG ONLY (?wxproxy=1): stand-in massing for the hall, corridor and water pavilion so the weather
// can be judged while the real building modules are still stubs. Registers eave lines + a few lamps
// and rebuilds the rain-occlusion map so rain/mist exclusion can be verified. Never used otherwise.
import * as THREE from 'three';
import { buildRainOcclusion } from '../../core/rainocc.js';

export function buildProxy(ctx, root) {
  const { layout, mats } = ctx;
  const H = layout.HALL, W = layout.hallToWorld;
  const g = new THREE.Group(); g.name = 'wxproxy';
  const mWall = mats.get('plaster_white'), mWood = mats.get('wood_frame'), mRoof = mats.clone('roof_tile', { side: THREE.DoubleSide }), mStone = mats.get('stone_granite');
  const mDark = new THREE.MeshStandardMaterial({ color: 0x1a1612, roughness: 0.9 });
  const box = (x0, x1, y0, y1, z0, z1, m) => {
    const b = new THREE.Mesh(new THREE.BoxGeometry(x1 - x0, y1 - y0, z1 - z0), m);
    b.position.set((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2); g.add(b); return b;
  };
  const cx = H.center[0], cz = H.center[1], fy = H.floorY;
  // platform
  box(cx + H.platform.minXr, cx + H.platform.maxXr, 0, fy, cz + H.platform.minZr, cz + H.platform.maxZr, mStone);
  // rear wall + gables
  box(cx - 6.0, cx + 6.0, fy, fy + 3.6, cz - 4.2 - 0.16, cz - 4.2 + 0.16, mWall);
  for (const s of [-1, 1]) box(cx + s * 5.85 - 0.19, cx + s * 5.85 + 0.19, fy, fy + 3.6, cz - 4.36, cz + 2.9, mWall);
  // front partition at zr=2.8 with dark door opening (centre) and windows
  box(cx - 5.85, cx - 0.72, fy, fy + 3.6, cz + 2.75, cz + 2.85, mWood);
  box(cx + 0.72, cx + 5.85, fy, fy + 3.6, cz + 2.75, cz + 2.85, mWood);
  box(cx - 0.72, cx + 0.72, fy + 3.0, fy + 3.6, cz + 2.75, cz + 2.85, mWood);
  box(cx - 5.7, cx + 5.7, fy, fy + 3.5, cz - 4.0, cz - 3.9, mDark); // dark interior backdrop
  // columns
  for (const xr of H.colX) for (const zr of [4.2, 2.8, -2.8, -4.2]) {
    const c = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.14, 3.5, 12), mWood);
    c.position.set(cx + xr, fy + 1.75, cz + zr); g.add(c);
  }
  // roof: two slopes from ridge to eave edge, slight concave not needed for proxy
  const ridgeY = fy + 6.1, eaveY = fy + H.eave.edgeY, half = 6.35;
  for (const s of [-1, 1]) {
    const z0 = 0, z1 = s * H.eave.edgeZ;
    const geo = new THREE.BufferGeometry();
    const v = [-half, ridgeY, cz + z0, half, ridgeY, cz + z0, -half, eaveY, cz + z1, half, eaveY, cz + z1];
    geo.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
    geo.setIndex(s > 0 ? [0, 2, 1, 1, 2, 3] : [0, 1, 2, 1, 3, 2]);
    geo.translate(cx, 0, 0);
    geo.computeVertexNormals();
    const roof = new THREE.Mesh(geo, mRoof); g.add(roof);
    // thickness slab to make it solid for occlusion
    const fascia = box(cx - half, cx + half, eaveY - 0.12, eaveY, cz + z1 - s * 0.06 - 0.03, cz + z1 - s * 0.06 + 0.03, mWood);
    void fascia;
    const pts = [];
    for (let i = 0; i <= 8; i++) pts.push([cx - half + i * (2 * half / 8), eaveY - 0.1, cz + z1]);
    ctx.addEaveLine(pts, { rate: 1, source: 'proxy-hall' });
  }
  // gable ends of roof
  for (const s of [-1, 1]) {
    const geo = new THREE.BufferGeometry();
    const x = cx + s * 5.85;
    geo.setAttribute('position', new THREE.Float32BufferAttribute([x, fy + 3.6, cz - 4.36, x, fy + 3.6, cz + 2.9, x, ridgeY, cz, x, fy + 3.6, cz + 4.4], 3));
    geo.setIndex([0, 1, 2, 1, 3, 2]); geo.computeVertexNormals();
    const m = new THREE.Mesh(geo, mWall); g.add(m);
  }

  // corridor: thin roof strip along the path with both-side eave lines
  const P = layout.CORRIDOR.path, hw = layout.CORRIDOR.width / 2 + 0.35, cy = layout.CORRIDOR.floorY + 2.75;
  const off = (s) => P.map((p, i) => {
    const a = P[Math.max(0, i - 1)], b = P[Math.min(P.length - 1, i + 1)];
    let dx = b[0] - a[0], dz = b[1] - a[1]; const l = Math.hypot(dx, dz); dx /= l; dz /= l;
    return [p[0] - dz * hw * s, p[1] + dx * hw * s];
  });
  const L = off(1), R = off(-1);
  for (let i = 0; i < P.length - 1; i++) {
    const geo = new THREE.BufferGeometry();
    const v = [L[i][0], cy, L[i][1], R[i][0], cy, R[i][1], L[i + 1][0], cy, L[i + 1][1], R[i + 1][0], cy, R[i + 1][1]];
    geo.setAttribute('position', new THREE.Float32BufferAttribute(v, 3)); geo.setIndex([0, 1, 2, 1, 3, 2]); geo.computeVertexNormals();
    const m = new THREE.Mesh(geo, mRoof); g.add(m);
    for (const sd of [L, R]) {
      const a = sd[i], b = sd[i + 1];
      const pa = new THREE.Vector3(a[0], 0, a[1]), pb = new THREE.Vector3(b[0], 0, b[1]);
      const len = pa.distanceTo(pb);
      for (let k = 0; k <= Math.ceil(len / 1.2); k++) {
        const t = k / Math.ceil(len / 1.2);
        const c = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 2.6, 8), mWood);
        const pp = pa.clone().lerp(pb, t); const dir = new THREE.Vector3(P[i][0], 0, P[i][1]).sub(pp).setY(0).normalize().multiplyScalar(0.35);
        c.position.set(pp.x + dir.x, layout.CORRIDOR.floorY + 1.3, pp.z + dir.z); g.add(c);
      }
    }
  }
  ctx.addEaveLine(L.map((p) => [p[0], cy - 0.02, p[1]]), { rate: 0.8, source: 'proxy-corridor' });
  ctx.addEaveLine(R.map((p) => [p[0], cy - 0.02, p[1]]), { rate: 0.8, source: 'proxy-corridor' });

  // water pavilion: slab roof + floor on piers, 4 eave lines (east ones drip into the pond)
  const WP = layout.WATER_PAVILION, o = 0.7, ry = WP.floorY + 3.1;
  box(WP.minX, WP.maxX, WP.floorY - 0.15, WP.floorY, WP.minZ, WP.maxZ, mStone);
  box(WP.minX - o, WP.maxX + o, ry, ry + 0.9, WP.minZ - o, WP.maxZ + o, mRoof);
  for (const [x, z] of [[WP.minX, WP.minZ], [WP.maxX, WP.minZ], [WP.minX, WP.maxZ], [WP.maxX, WP.maxZ]]) {
    const c = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 2.9, 10), mWood); c.position.set(x + 0.2 * Math.sign(-x + (WP.minX + WP.maxX) / 2), WP.floorY + 1.45, z + 0.2 * Math.sign(-z + (WP.minZ + WP.maxZ) / 2)); g.add(c);
  }
  const x0 = WP.minX - o, x1 = WP.maxX + o, z0 = WP.minZ - o, z1 = WP.maxZ + o, ey = ry - 0.02;
  ctx.addEaveLine([[x0, ey, z0], [x1, ey, z0]], { source: 'proxy-wp' });
  ctx.addEaveLine([[x1, ey, z0], [x1, ey, z1]], { source: 'proxy-wp' });
  ctx.addEaveLine([[x1, ey, z1], [x0, ey, z1]], { source: 'proxy-wp' });
  ctx.addEaveLine([[x0, ey, z1], [x0, ey, z0]], { source: 'proxy-wp' });

  root.add(g);
  // lamps: two porch lanterns, one inside the hall, one at the water pavilion
  const lantern = new THREE.MeshStandardMaterial({ color: 0x8a3a20, emissive: 0xff9a4a, emissiveIntensity: 0 });
  ctx.lights.addEmissive(lantern, { color: 0xff9a4a, intensity: 4 });
  const addL = (p, I = 6) => {
    const s = new THREE.Mesh(new THREE.SphereGeometry(0.17, 16, 12), lantern); s.position.set(...p); s.scale.y = 1.25; g.add(s);
    ctx.lights.addLamp({ position: p, intensity: I, distance: 10, color: 0xffa04a, flicker: 0.2 });
  };
  addL(W(-1.7, 2.75, 4.0)); addL(W(1.7, 2.75, 4.0)); addL(W(0, 2.4, 0.5), 4);
  addL([WP.maxX - 0.3, WP.floorY + 2.5, (WP.minZ + WP.maxZ) / 2], 5);
  addL([-18.0, layout.CORRIDOR.floorY + 2.3, -5.5], 4);

  g.updateMatrixWorld(true);
  ctx.rainOcc = buildRainOcclusion(ctx);
  return g;
}
