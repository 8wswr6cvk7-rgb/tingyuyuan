// terrain/lantern.js — 石灯 stone lanterns beside the paths and the water: low warm (2200 K) unshadowed lamps whose
// light streaks across the wet paving and the pond at night. Stone parts go into the shared granite builder (no
// extra draw calls); the paper panels of all lanterns are one merged emissive mesh (the lamp housing).
import * as THREE from 'three';
import { addStone } from './geom.js';
import { tintGranite } from './stone.js';

// [x, z, yaw] — beside the 曲桥's south landing (over the water), by the stone table in the south grove,
// at the 平桥 / hill-foot landing by the inlet
export const STONE_LANTERNS = [
  { id: 'bridgeS', pos: [-12.45, 9.1], yaw: 0.35 },
  { id: 'table', pos: [0.75, 18.1], yaw: -0.2 },
  { id: 'inlet', pos: [13.85, -8.05], yaw: 0.6 },
  // r5 (art#19): two low warm points for the dark east half at night — on the north-shore walk under the willow
  // (pond side of the slab path, light across the wet slabs and the water) and by the NE accent stones / loquat
  { id: 'willowBank', pos: [8.5, -5.19], yaw: 0.15 },   // at the path edge (inside the path clearance: no plant on it)
  { id: 'neAccent', pos: [18.4, -13.6], yaw: 0.4 },
];
const LANTERN_2200K = 0xff9a40;

const poly = (cx, cz, r, n, rot) => Array.from({ length: n }, (_, i) => {
  const a = rot + (i / n) * Math.PI * 2;
  return [cx + Math.cos(a) * r, cz + Math.sin(a) * r];
});
const rect = (cx, cz, hx, hz, rot) => {
  const c = Math.cos(rot), s = Math.sin(rot);
  return [[-hx, -hz], [hx, -hz], [hx, hz], [-hx, hz]].map(([a, b]) => [cx + a * c - b * s, cz + a * s + b * c]);
};

/**
 * Build the lanterns. env: { mb (MeshBuilder set), gh (terrain height), rand }
 * Returns { paperMesh, lamps: [] }.
 */
export function buildStoneLanterns(ctx, root, env) {
  const { mb, gh } = env;
  const r = env.rand('stone-lanterns');
  const paper = { P: [], I: [] };
  const lamps = [];
  const paperMat = new THREE.MeshStandardMaterial({ name: 'terrain_lantern_paper', color: 0xbcab88, roughness: 0.82, metalness: 0,
    emissive: new THREE.Color(LANTERN_2200K), emissiveIntensity: 0 });
  paperMat.userData.translucency = 0.5;
  // r3b: library sheet translucency for a CLOSED shell (daylight through the paper; the lamp inside transmits
  // through it at night, so the emissive glow is lowered to avoid doubling)
  try { ctx.mats.upgrade(paperMat, { sss: { mode: 'sheet', shell: true, color: 0xffe0b0, strength: 0.55 } }); } catch (e) { /* library without upgrade() */ }
  for (const L of STONE_LANTERNS) {
    const [x0, z0] = L.pos, yaw0 = L.yaw;
    const g = gh(x0, z0);
    // r3b de-perfection: the stack has settled — a slight lean (0.6-1.4 deg) and every part a little turned /
    // shifted on the one below (hand-set, re-set after a frost or a knock)
    const la = r() * 6.2832, lk = 0.01 + 0.015 * r();
    let x = x0, z = z0, yaw = yaw0;
    const at = (yh) => { x = x0 + Math.cos(la) * lk * (yh - g) + (r() - 0.5) * 0.006; z = z0 + Math.sin(la) * lk * (yh - g) + (r() - 0.5) * 0.006; yaw = yaw0 + (r() - 0.5) * 0.07; };
    const tint = () => tintGranite(r).map((v, i) => v * [0.78, 0.77, 0.74][i] * (0.92 + 0.12 * r()));
    const common = () => ({ segs: 2, uvRot: r() * 6.28, uvOff: [r() * 20, r() * 20], rand: r(), edgeDark: 0.8, footDark: 0.55, chip: 0.4 + 0.3 * r(), chipSize: 0.01 });
    // 基座 hexagonal plinth, bedded in the soil
    const y0 = g + 0.1;
    at(g);
    addStone(mb.granite, { poly: poly(x, z, 0.21, 6, yaw), top: { y: y0 }, bottom: g - 0.08, bevel: 0.008, color: tint(), dome: 0.004, topNoise: 0.003, ...common() });
    // 竿 octagonal shaft with a small collar
    const y1 = y0 + 0.46;
    at(y0);
    addStone(mb.granite, { poly: poly(x, z, 0.068, 8, yaw + 0.2), top: { y: y1 }, bottom: y0 - 0.02, bevel: 0.006, color: tint(), ...common(), chip: 0.2 });
    addStone(mb.granite, { poly: poly(x, z, 0.1, 8, yaw + 0.2), top: { y: y0 + 0.05 }, bottom: y0 - 0.01, bevel: 0.008, color: tint(), ...common() });
    // 中台 platform
    const y2 = y1 + 0.075;
    at(y1);
    addStone(mb.granite, { poly: rect(x, z, 0.17, 0.17, yaw), top: { y: y2 }, bottom: y1 - 0.005, bevel: 0.01, round: 0.012, color: tint(), dome: 0.006, ...common() });
    // 火袋 light chamber: four corner posts, a lintel ring; paper panels between the posts
    const y3 = y2 + 0.23;
    at(y2);
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const loc = (a, b) => [x + a * c - b * s, z + a * s + b * c];
    for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const [px, pz] = loc(a * 0.112, b * 0.112);
      addStone(mb.granite, { poly: rect(px, pz, 0.026, 0.026, yaw), top: { y: y3 }, bottom: y2 - 0.005, bevel: 0.004, color: tint(), ...common(), chip: 0.25 });
    }
    const yL = y3 + 0.035;
    addStone(mb.granite, { poly: rect(x, z, 0.145, 0.145, yaw), top: { y: yL }, bottom: y3 - 0.002, bevel: 0.006, color: tint(), ...common() });
    // paper panels (a slightly inset box; the posts cover its corners)
    {
      const h = 0.112, y = (y2 + y3) / 2, hy = (y3 - y2) / 2 - 0.004;
      const base = paper.P.length / 3;
      const corners = [[-h, -h], [h, -h], [h, h], [-h, h]].map(([a, b]) => loc(a, b));
      for (let k = 0; k < 4; k++) {
        const A = corners[k], B = corners[(k + 1) % 4];
        paper.P.push(A[0], y - hy, A[1], B[0], y - hy, B[1], B[0], y + hy, B[1], A[0], y + hy, A[1]);
        const o = base + k * 4;
        paper.I.push(o, o + 1, o + 2, o, o + 2, o + 3);
      }
    }
    // 窗棂: stone mullions in front of the paper — two uprights and a transom per face (six panes)
    {
      const h = 0.118, ym = (y2 + y3) / 2 + (r() - 0.5) * 0.01, bw = 0.0055;
      for (let k = 0; k < 4; k++) {
        const ang = yaw + k * Math.PI / 2;   // face k: outward normal = local -b rotated by k quarter turns
        const nx = Math.sin(ang), nz = -Math.cos(ang), tx = Math.cos(ang), tz = Math.sin(ang);
        for (const t of [-0.036, 0.036]) {
          const cx = x + nx * h + tx * t, cz = z + nz * h + tz * t;
          addStone(mb.granite, { poly: rect(cx, cz, bw, bw, ang), top: { y: y3 - 0.003 }, bottom: y2 + 0.002, bevel: 0.0018, segs: 1, color: tint(),
            uvRot: r() * 6.28, uvOff: [r() * 20, r() * 20], rand: r(), edgeDark: 0.85, footDark: 0.8 });
        }
        addStone(mb.granite, { poly: rect(x + nx * h, z + nz * h, 0.088, bw, ang), top: { y: ym + bw }, bottom: ym - bw, bevel: 0.0018, segs: 1, color: tint(),
          uvRot: r() * 6.28, uvOff: [r() * 20, r() * 20], rand: r(), edgeDark: 0.85, footDark: 0.8 });
      }
    }
    // 笠 cap: a broad hipped stone roof with a crowned top, then the 宝珠 finial
    at(y3);
    const y4 = yL + 0.06;
    addStone(mb.granite, { poly: rect(x, z, 0.25, 0.25, yaw), round: 0.05, roundSegs: 3, top: { y: y4 }, bottom: yL - 0.005, bevel: 0.018, segs: 3,
      dome: 0.1, topRings: [0.85, 0.62, 0.38, 0.16], topNoise: 0.004, topFreq: 5, color: tint(), uvRot: r() * 6.28, uvOff: [r() * 20, r() * 20], rand: r(), edgeDark: 0.75, footDark: 0.6, chip: 0.6, chipSize: 0.016 });
    const yF = y4 + 0.1;
    addStone(mb.granite, { poly: poly(x, z, 0.055, 10, 0), top: { y: yF + 0.02 }, bottom: yF - 0.03, bevel: 0.03, segs: 3, dome: 0.035, color: tint(),
      uvRot: 0, uvOff: [r() * 20, r() * 20], rand: r(), edgeDark: 0.9, footDark: 0.8 });
    addStone(mb.granite, { poly: poly(x, z, 0.075, 8, 0.3), top: { y: yF - 0.025 }, bottom: yF - 0.06, bevel: 0.012, color: tint(), ...common() });
    ctx.collision.addCylinder(x, z, 0.2, g, yF + 0.05);
    // low, unshadowed 2200 K lamp in the chamber (1-3 cd), slight flame flicker
    lamps.push({ id: L.id, pos: [x, (y2 + y3) / 2, z] });
  }
  // merged paper housing
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(paper.P, 3));
  geo.setIndex(paper.I);
  geo.computeVertexNormals();
  // panels are single quads facing outward; render both sides (seen through the opposite window)
  paperMat.side = THREE.DoubleSide;
  const mesh = new THREE.Mesh(geo, paperMat);
  mesh.name = 'stone_lantern_paper';
  mesh.userData.lampShell = true;
  const pre = new THREE.MeshNormalMaterial({ side: THREE.DoubleSide });
  pre.blending = THREE.NoBlending; pre.opacity = 1 - 0.82;   // alpha = smoothness (core/post.js convention)
  mesh.userData.prepassMaterial = pre;
  ctx.tag(mesh, { noCastShadow: true, noPointShadow: true });
  root.add(mesh);
  ctx.lights.addEmissive(paperMat, { color: LANTERN_2200K, intensity: 0.5, flicker: 0.2 });
  const out = [];
  for (const l of lamps) {
    const light = ctx.lights.addLamp({ position: l.pos, color: LANTERN_2200K, intensity: 2.2, distance: 6.5, decay: 2, flicker: 0.2,
      castShadow: false, name: 'stone-lantern-' + l.id, kind: 'lantern', sourceRadius: 0.08, housing: mesh });
    if (light) out.push(light);
  }
  return { paperMesh: mesh, lamps: out };
}

