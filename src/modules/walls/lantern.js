// Hanging silk lantern 灯笼 (hexagonal, bulged silk panels on bamboo ribs, turned wooden caps, cord + tassel)
// with its own sway pivot and a managed point light. Silk uses the walls 'glow' material (atlas silk cell).
import * as THREE from 'three';
import { Soup, cylinder, chamferBox, transformSoup } from './geo.js';

const add = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];

/**
 * o: { hang: [x,y,z] cord top (world), drop: cord length to the lantern top, R, H, sides, light: {...addLamp opts} }
 * returns { pivot, light }
 */
export function buildLantern(ctx, root, M, o) {
  const R = o.R ?? 0.15, H = o.H ?? 0.34, drop = o.drop ?? 0.25;
  // r3: 24 facets (8 bamboo ribs, 3 silk facets per panel), 10 rows, rib and band texture aligned per panel,
  // strand-card tassel, knot + cord; silk shell is the lamp housing (prepass + sourceRadius for the FX layer)
  const sides = 24, perPanel = 3, NY = 10;
  const silk = new Soup(true), frame = new Soup(false);
  // r5 (art#11): silk glow gain (glow material: vertex b x 2.5): 1 clipped the shell to flat white under bloom
  silk.col = [1, 1, o.glow ?? 1];
  const cy = -drop - H / 2 - 0.05;                    // lantern centre relative to the pivot
  const cell = M.glowCells?.silk || [0, 0, 0.25, 0.5];
  const bulge = (a, y) => { const kk = 1 - Math.pow(y / (H / 2), 2) * 0.3; return [Math.cos(a) * R * kk, cy + y, Math.sin(a) * R * kk]; };
  const du = cell[2] - cell[0];
  for (let k = 0; k < sides; k++) {
    const a0 = k / sides * Math.PI * 2, a1 = (k + 1) / sides * Math.PI * 2;
    const pnl = Math.floor(k / perPanel) % 6, t0 = (k % perPanel) / perPanel, t1 = (k % perPanel + 1) / perPanel;
    const u0 = cell[0] + du * (pnl + t0) / 6, u1 = cell[0] + du * (pnl + t1) / 6;
    // silk panels sag very slightly between ribs
    const sag = (t) => 1 - 0.018 * Math.sin(Math.PI * t);
    for (let j = 0; j < NY; j++) {
      const y0 = -H / 2 + H * j / NY, y1 = -H / 2 + H * (j + 1) / NY;
      const v0 = cell[1] + (cell[3] - cell[1]) * (j / NY), v1 = cell[1] + (cell[3] - cell[1]) * ((j + 1) / NY);
      const P = (a, y, t) => { const q = bulge(a, y); const k2 = sag(t); return [q[0] * k2, q[1], q[2] * k2]; };
      const N = (a, y) => { const ny = (y / (H / 2)) * 0.5; const l = Math.hypot(1, ny); return [Math.cos(a) / l, ny / l, Math.sin(a) / l]; };
      silk.quad({ p: P(a0, y0, t0), n: N(a0, y0), uv: [u0, v0] }, { p: P(a1, y0, t1), n: N(a1, y0), uv: [u1, v0] }, { p: P(a1, y1, t1), n: N(a1, y1), uv: [u1, v1] }, { p: P(a0, y1, t0), n: N(a0, y1), uv: [u0, v1] });
    }
    // bamboo rib at every panel edge (slightly proud of the silk)
    if (k % perPanel === 0) {
      for (let j = 0; j < NY; j++) {
        const y0 = -H / 2 + H * j / NY, y1 = -H / 2 + H * (j + 1) / NY;
        const p0 = bulge(a0, y0), p1 = bulge(a0, y1);
        const ro = (p) => [p[0] * 1.025, p[1], p[2] * 1.025];
        const q = new Soup(); const L = Math.hypot(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]);
        const m = new THREE.Matrix4().lookAt(new THREE.Vector3(...ro(p0)), new THREE.Vector3(...ro(p1)), new THREE.Vector3(0, 1, 0.0001));
        const mid = add(ro(p0), [(p1[0] - p0[0]) / 2, (p1[1] - p0[1]) / 2, (p1[2] - p0[2]) / 2]);
        m.setPosition(...mid);
        chamferBox(q, 0.009, 0.009, L + 0.003, 0.002, m);
        frame.append(q);
      }
    }
  }
  // turned caps (24 seg) with a bead, cord
  const top = cy + H / 2, bot = cy - H / 2, rT = R * 0.7;
  cylinder(frame, 0, 0, top - 0.006, top + 0.03, [rT * 1.08, rT * 0.92], 24, { capTop: true });
  cylinder(frame, 0, 0, top + 0.03, top + 0.042, [rT * 0.78, rT * 0.72], 24, { capTop: true });
  cylinder(frame, 0, 0, top + 0.042, top + 0.07, [R * 0.26, R * 0.18], 16, { capTop: true });
  cylinder(frame, 0, 0, bot - 0.03, bot + 0.006, [rT * 0.92, rT * 1.08], 24, { capBottom: true });
  cylinder(frame, 0, 0, bot - 0.045, bot - 0.03, [R * 0.3, R * 0.62], 16, { capBottom: true });
  cylinder(frame, 0, 0, top + 0.07, 0, 0.004, 6, {});
  // tassel: knot bead + 14 silk strands (thin tapered prisms) splaying a little; glow material with an unlit tint
  const tas = new Soup(true); tas.col = [0.5, 0.1, 0.0];
  const tasU = [cell[0] + du * 0.02, cell[1] + (cell[3] - cell[1]) * 0.5];
  {
    const g = new THREE.SphereGeometry(0.016, 10, 6); g.translate(0, bot - 0.065, 0);
    const pos = g.attributes.position, nor = g.attributes.normal, idx = g.index.array;
    const V = (v) => ({ p: [pos.getX(v), pos.getY(v), pos.getZ(v)], n: [nor.getX(v), nor.getY(v), nor.getZ(v)], uv: tasU });
    for (let i = 0; i < idx.length; i += 3) tas.tri(V(idx[i]), V(idx[i + 1]), V(idx[i + 2]));
    cylinder(tas, 0, 0, bot - 0.11, bot - 0.075, [0.014, 0.011], 12, {});
    const rr = (i) => { const x = Math.sin(i * 12.9898) * 43758.5453; return x - Math.floor(x); };
    for (let i = 0; i < 14; i++) {
      const ang = i / 14 * Math.PI * 2 + rr(i) * 0.3, r0 = 0.008, len = 0.2 + 0.05 * rr(i + 7), spread = 0.018 + 0.01 * rr(i + 3);
      const segs = 4, w = 0.0028;
      let prev = null;
      for (let k = 0; k <= segs; k++) {
        const t = k / segs, rad = r0 + spread * Math.sqrt(t);
        const c = [Math.cos(ang) * rad, bot - 0.11 - len * t, Math.sin(ang) * rad];
        const ring = [0, 1, 2].map((q) => { const aa = q / 3 * Math.PI * 2; return [c[0] + Math.cos(aa) * w * (1 - 0.4 * t), c[1], c[2] + Math.sin(aa) * w * (1 - 0.4 * t)]; });
        if (prev) for (let q = 0; q < 3; q++) {
          const q1 = (q + 1) % 3, aa = (q + 0.5) / 3 * Math.PI * 2, n = [Math.cos(aa), 0, Math.sin(aa)];
          tas.quad({ p: prev[q], n, uv: tasU }, { p: prev[q1], n, uv: tasU }, { p: ring[q1], n, uv: tasU }, { p: ring[q], n, uv: tasU });
        }
        prev = ring;
      }
    }
  }
  const pivot = new THREE.Group(); pivot.name = o.name || 'walls_lantern';
  pivot.position.set(...o.hang); root.add(pivot);
  silk.append(tas);
  const ms = new THREE.Mesh(silk.geometry(), M.glow); ms.name = pivot.name + '_silk';
  const mf = new THREE.Mesh(frame.geometry(), M.woodFrame); mf.name = pivot.name + '_frame';
  pivot.add(ms, mf);
  ctx.tag(ms, { noCastShadow: true, noAO: true }); ctx.tag(mf, { noCastShadow: true });
  // FX duties (CONTRACT 11.2 / 11.3): the silk shell is visible to the prepass, the lantern sways (transient for TAA)
  ms.userData.prepassMaterial = new THREE.MeshNormalMaterial();
  ms.userData.lampShell = true;
  ms.userData.taaLayer = true; mf.userData.taaLayer = true;
  let light = null;
  if (o.light) light = ctx.lights.addLamp({ parent: pivot, position: [0, cy, 0], dynamicShadow: false, housing: [ms], sourceRadius: R * 0.85, kind: 'lantern', ...o.light });
  const w = ctx.env.uniforms.uWind, ph = o.phase ?? 0, amp = o.amp ?? 1;
  ctx.onUpdate((dt, t) => {
    const s = w.value.z * (0.6 + 0.4 * w.value.w) * amp;
    pivot.rotation.x = s * (0.035 * Math.sin(t * 1.05 + ph) + 0.015 * Math.sin(t * 2.3 + 1.1 + ph));
    pivot.rotation.z = s * (0.03 * Math.sin(t * 0.83 + 0.7 + ph) + 0.012 * Math.sin(t * 1.9 + ph));
  });
  return { pivot, light, centerY: cy };
}

/** timber wall bracket 挑头 (r3): warm timber like the pavilion frame, a 9 cm arm ending in a carved cloud-scroll
 *  head, a carved 雀替-like spandrel plate under it (curved edge, small scroll foot) instead of a straight brace,
 *  and a wall plate. Returns the hook point under the arm end. */
export function buildBracket(B, w0, out, y, len = 0.55) {
  const X = [out[0], 0, out[1]], Z = [-out[1], 0, out[0]];
  const place = (g, depth) => {
    g.translate(0, 0, -depth / 2);
    const m = new THREE.Matrix4().set(X[0], 0, Z[0], w0[0], 0, 1, 0, y, X[2], 0, Z[2], w0[1], 0, 0, 0, 1);
    g.applyMatrix4(m); B.geo('woodFrame', g);
  };
  const ext = (shape, depth) => new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: true, bevelThickness: 0.005, bevelSize: 0.004, bevelSegments: 2, curveSegments: 10, steps: 1 });
  // arm (local x out from the wall, y up from the arm top) with a cloud-scroll head
  const L = len;
  const arm = new THREE.Shape();
  arm.moveTo(0, 0); arm.lineTo(L - 0.1, 0);
  arm.bezierCurveTo(L - 0.06, 0.004, L - 0.045, 0.04, L - 0.01, 0.046);
  arm.bezierCurveTo(L + 0.03, 0.05, L + 0.045, 0.012, L + 0.028, -0.014);
  arm.bezierCurveTo(L + 0.016, -0.034, L - 0.012, -0.032, L - 0.016, -0.014);
  arm.bezierCurveTo(L - 0.02, 0.0, L - 0.002, 0.012, L + 0.008, -0.002);
  arm.bezierCurveTo(L + 0.012, -0.03, L - 0.02, -0.06, L - 0.05, -0.072);
  arm.bezierCurveTo(L - 0.07, -0.08, L - 0.09, -0.09, L - 0.12, -0.09);
  arm.lineTo(0, -0.09); arm.lineTo(0, 0);
  place(ext(arm, 0.085), 0.085);
  // spandrel plate: concave sweep from under the arm down to the wall, ending in a small scroll foot
  const sp = new THREE.Shape();
  sp.moveTo(0, -0.09); sp.lineTo(L * 0.62, -0.09);
  sp.bezierCurveTo(L * 0.4, -0.1, L * 0.2, -0.16, 0.09, -0.3);
  sp.bezierCurveTo(0.075, -0.33, 0.085, -0.36, 0.062, -0.372);
  sp.bezierCurveTo(0.04, -0.384, 0.02, -0.37, 0.026, -0.352);
  sp.bezierCurveTo(0.03, -0.34, 0.044, -0.345, 0.044, -0.356);
  sp.bezierCurveTo(0.03, -0.39, 0.012, -0.4, 0, -0.4);
  sp.lineTo(0, -0.09);
  place(ext(sp, 0.04), 0.04);
  // wall plate
  const wp = new THREE.Shape(); wp.moveTo(-0.03, 0.03); wp.lineTo(0.0, 0.03); wp.lineTo(0.0, -0.46); wp.lineTo(-0.03, -0.46); wp.lineTo(-0.03, 0.03);
  place(ext(wp, 0.11), 0.11);
  return [w0[0] + out[0] * (L - 0.06), y - 0.09, w0[1] + out[1] * (L - 0.06)];
}

/** r3: small granite 石灯笼 where the path reaches 听松半亭 (low warm light for the night garden: 2200 K, ~1.6 cd,
 *  unshadowed). Stone parts go to the granite bucket; the paper firebox is its own glow mesh (lamp housing). */
export function buildStoneLantern(ctx, B, root, M, x, z, yaw = 0, o = {}) {
  const g = ctx.layout.groundHeight(x, z);
  const c = Math.cos(yaw), s = Math.sin(yaw);
  const T = (lx, y, lz) => new THREE.Matrix4().makeRotationY(-yaw).setPosition(x + lx * c - lz * s, g + y, z + lx * s + lz * c);
  const box = (w, h, d, y, ch = 0.008, lx = 0, lz = 0) => { const q = new Soup(); chamferBox(q, w, h, d, ch, T(lx, y, lz)); B.soup('granite').append(q); };
  box(0.38, 0.07, 0.38, 0.035 - 0.02, 0.012);            // footing slab (slightly sunk)
  box(0.26, 0.06, 0.26, 0.08, 0.01);                     // plinth
  { const q = new Soup(); cylinder(q, 0, 0, 0.11, 0.5, [0.075, 0.062], 8, {}); transformSoup(q, T(0, 0, 0)); B.soup('granite').append(q); }   // octagonal shaft
  box(0.3, 0.05, 0.3, 0.52, 0.01);                       // 中台
  const yF0 = 0.545, yF1 = 0.75;
  for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) box(0.045, yF1 - yF0, 0.045, (yF0 + yF1) / 2, 0.006, a * 0.1, b * 0.1);   // firebox posts
  box(0.25, 0.03, 0.25, yF0 + 0.012, 0.006);
  // cap: stepped pyramid roof with slightly lifted corners + finial
  box(0.4, 0.035, 0.4, yF1 + 0.018, 0.01);
  box(0.32, 0.04, 0.32, yF1 + 0.055, 0.012);
  box(0.2, 0.04, 0.2, yF1 + 0.095, 0.012);
  { const q = new Soup(); cylinder(q, 0, 0, yF1 + 0.115, yF1 + 0.175, [0.05, 0.012], 10, { capTop: true }); transformSoup(q, T(0, 0, 0)); B.soup('granite').append(q); }
  // paper firebox (glow atlas lattice cell 步步锦) — emissive via vertex colour (r > 0.6, b = gain)
  const pap = new Soup(true); pap.col = [0.95, 0.9, 0.42];
  const hw = 0.082, y0 = yF0 + 0.03, y1 = yF1 - 0.005;
  const cell = [0, 0.5, 0.25, 1.0];
  for (let k = 0; k < 4; k++) {
    const a = k * Math.PI / 2, nx = Math.cos(a), nz = Math.sin(a), tx = -nz, tz = nx;
    const P = (u, y) => { const lx = nx * hw + tx * u, lz = nz * hw + tz * u; return [x + lx * c - lz * s, g + y, z + lx * s + lz * c]; };
    const n = [nx * c - nz * s, 0, nx * s + nz * c];
    pap.quad({ p: P(-hw, y0), n, uv: [cell[0], cell[1]] }, { p: P(hw, y0), n, uv: [cell[2], cell[1]] }, { p: P(hw, y1), n, uv: [cell[2], cell[3]] }, { p: P(-hw, y1), n, uv: [cell[0], cell[3]] });
  }
  const mp = new THREE.Mesh(pap.geometry(), M.glow); mp.name = o.name || 'walls_stone_lantern_paper';
  root.add(mp);
  ctx.tag(mp, { noCastShadow: true, noAO: true });
  mp.userData.prepassMaterial = new THREE.MeshNormalMaterial();
  mp.userData.lampShell = true; mp.userData.taaLayer = true;
  ctx.collision.addCylinder(x, z, 0.2, g, g + yF1 + 0.17);
  return ctx.lights.addLamp({ position: [x, g + (y0 + y1) / 2, z], color: 0xffa24f, intensity: o.intensity ?? 1.6, distance: o.distance ?? 5, decay: 2,
    flicker: 0.2, castShadow: false, kind: 'lantern', sourceRadius: 0.07, housing: [mp], name: o.lightName || 'tingsong_stone_lantern' });
}
