// hall_frame — close-look details:
//   * bedroom-side 山尖 infill (xr = -2.25): plastered 竹编 panels set between 大梁, 山界梁, 童柱 and the roof,
//     recessed behind the members so the carved 山雾云 stay proud on the hall face; also above the rear 眉川.
//   * 棹木: carved boards leaning out from both sides of every 大梁 end, on the 蒲鞋头.
//   * wrought-iron hoops binding the porch purlin joints, rows of nail heads on 眠檐 / 瓦口板 / 里口木,
//     lantern hooks under the porch 轩梁.
//   * purlin joint seams over the frames (the bays are separate logs).
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { panel, extrude, bandPolygon, shade, uvShift, boxMM, lathe, loft, scanPanel } from './geom.js';
import { KIND } from './hfmat.js';

const V3 = THREE.Vector3;
const sm = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

function spiral(cx, cy, r0, turns, width, dir = 1) {
  const inner = [], outer = [], N = 24;
  for (let i = 0; i <= N; i++) {
    const t = i / N, a = dir * t * turns * Math.PI * 2, rr = r0 * (0.2 + 0.8 * t);
    inner.push([cx + (rr - width / 2) * Math.cos(a), cy + (rr - width / 2) * Math.sin(a)]);
    outer.push([cx + (rr + width / 2) * Math.cos(a), cy + (rr + width / 2) * Math.sin(a)]);
  }
  return outer.concat(inner.reverse());
}

export function buildDetails(ctx, S, B, r, roofInfo) {
  const H = S.H;
  const res = { iron: { nails: [], hoops: [] } };
  const xInt = [H.colX[1], H.colX[2]];
  const bb = H.bigBeam;

  // ================================================================ bedroom 山尖 infill (xr = -2.25 only)
  {
    const xc = H.colX[1];                          // -2.25
    const xHall = xc - 0.052, xBed = xc - 0.074;   // hall face behind the 山雾云 (back at xc-0.043), bedroom face
    const beamTop = (z) => bb.top + 0.018 * Math.max(0, 1 - (z / 2.5) ** 2) - 0.02;
    const roofAt = (z) => S.B(z) - 0.004;          // rafter undersides (purlin tops)
    const ol = [];
    for (let i = 0; i <= 28; i++) { const z = -2.8 + 5.6 * (i / 28); ol.push([z, beamTop(z)]); }
    for (const z of [2.8, 1.4, 0.0, -1.4, -2.8]) ol.push([z, roofAt(z)]);
    const soot = (x, y, z) => { const s = sm(3.7, 6.0, y); const k = 0.9; return [k * (1 - 0.34 * s), k * (0.985 - 0.37 * s), k * (0.95 - 0.42 * s)]; };
    B.add('pl|int', scanPanel(ol, [], 'x', xHall, 1, (a, b) => soot(0, b, a), { da: 0.08, rows: 24 }));
    B.add('pl|int', scanPanel(ol, [], 'x', xBed, -1, (a, b) => soot(0, b, a), { da: 0.08, rows: 24 }));
    // above the rear 眉川 (bedroom <-> rear passage)
    const mei = (z) => { const t = (z + 4.2) / 1.4; return 3.05 + 0.27 * t + 0.07 * Math.sin(Math.PI * t) + 0.25 - 0.02; };
    const ol2 = [];
    for (let i = 0; i <= 12; i++) { const z = -4.15 + (4.15 - 2.8) * (i / 12); ol2.push([z, mei(z)]); }
    ol2.push([-2.8, roofAt(-2.8)], [-4.15, roofAt(-4.15)]);
    B.add('pl|int', scanPanel(ol2, [], 'x', xc - 0.02, 1, (a, b) => soot(0, b, a), { da: 0.08, rows: 8 }));
    B.add('pl|int', scanPanel(ol2, [], 'x', xc - 0.045, -1, (a, b) => soot(0, b, a), { da: 0.08, rows: 8 }));
    // timber edge strips (压条) where the infill meets the beam tops, both faces
    for (const [xf, s] of [[xHall, 1], [xBed, -1]]) {
      const st = [];
      for (let i = 0; i <= 20; i++) { const z = -2.62 + 5.24 * (i / 20); st.push({ c: new V3(xf + s * 0.008, beamTop(z) + 0.035, z), ax: new V3(s, 0, 0), ay: new V3(0, 1, 0), pts: [[-0.009, -0.016], [0.009, -0.016], [0.009, 0.016], [-0.009, 0.016]] }); }
      // ax x ay must point along +z: (s,0,0)x(0,1,0) = (0,0,s)
      const g = loft(s > 0 ? st : st.slice().reverse());
      shade(g, () => [0.86, 0.84, 0.82]);
      B.add('wood|int', g);
    }
  }

  // ================================================================ 棹木 on both sides of each 大梁 end
  {
    const dS = H.colDiameter.step;
    const outline = [[0.07, 0], [0.33, 0], [0.38, 0.05], [0.43, 0.13], [0.45, 0.2]];
    for (let i = 0; i <= 30; i++) { const t = i / 30, a = Math.PI * (0.08 + 0.84 * t); const sc = 0.012 * Math.abs(Math.sin(t * Math.PI * 5)); outline.push([0.2 + (0.25 + sc) * Math.cos(a), 0.15 + (0.17 + sc) * Math.sin(a)]); }
    outline.push([-0.05, 0.2], [-0.03, 0.13], [0.02, 0.05]);
    const insetPts = outline.map(([a, b]) => [0.2 + (a - 0.2) * 0.84, 0.15 + (b - 0.15) * 0.8 - 0.004]);
    for (const xc of xInt) for (const s of [1, -1]) {
      const zFace = s * (Math.abs(H.rowZ.frontStep) - dS / 2);   // column face (2.65)
      const dir = -s;                                              // toward the span
      const y0 = bb.bottom - 0.125 - 0.06 - 0.09 + 0.085;         // on the 蒲鞋头 arm
      for (const side of [-1, 1]) {
        // board in its own (u along the beam from the column face, v up) coordinates, extruded 0.024
        const parts = [];
        parts.push(extrude(outline, 0.024, 'xy', [0, 0, 0], { bevel: 0.005, bevelSegments: 1 }));
        parts.push(extrude(bandPolygon([...insetPts, insetPts[0]], 0.006), 0.034, 'xy', [0, 0, 0], { bevel: 0.002, bevelSegments: 1 }));
        // peony: rosette + two curling leaves + small buds
        const ros = []; for (let i = 0; i < 40; i++) { const a = (i / 40) * Math.PI * 2; const rr = 0.04 + 0.012 * Math.cos(6 * a) + 0.004 * Math.cos(13 * a); ros.push([0.21 + rr * Math.cos(a), 0.14 + rr * Math.sin(a) * 0.85]); }
        parts.push(extrude(ros, 0.04, 'xy', [0, 0, 0], { bevel: 0.004, bevelSegments: 1 }));
        const core = []; for (let i = 0; i < 16; i++) { const a = (i / 16) * Math.PI * 2; core.push([0.21 + 0.016 * Math.cos(a), 0.14 + 0.014 * Math.sin(a)]); }
        parts.push(extrude(core, 0.048, 'xy', [0, 0, 0], { bevel: 0.003, bevelSegments: 1 }));
        parts.push(extrude(spiral(0.1, 0.12, 0.05, 1.2, 0.011, 1), 0.036, 'xy', [0, 0, 0], { bevel: 0.002, bevelSegments: 1, curveSegments: 3 }));
        parts.push(extrude(spiral(0.32, 0.12, 0.05, 1.2, 0.011, -1), 0.036, 'xy', [0, 0, 0], { bevel: 0.002, bevelSegments: 1, curveSegments: 3 }));
        for (const [bx, by] of [[0.13, 0.215], [0.29, 0.215]]) {
          const bud = []; for (let i = 0; i < 12; i++) { const a = (i / 12) * Math.PI * 2; bud.push([bx + 0.016 * Math.cos(a), by + 0.013 * Math.sin(a)]); }
          parts.push(extrude(bud, 0.038, 'xy', [0, 0, 0], { bevel: 0.002, bevelSegments: 1 }));
        }
        const g = mergeGeometries(parts, false);
        // place: u -> z (dir), v -> y, extrusion (z) -> x outward; lean the top away from the beam by 22 deg
        const m = new THREE.Matrix4();
        const ex = new V3(0, 0, dir), ey = new V3(0, 1, 0), ez = new V3().crossVectors(ex, ey);   // board normal
        if (ez.x * side < 0) ez.negate();
        const lean = 0.38;
        const eyL = ey.clone().multiplyScalar(Math.cos(lean)).addScaledVector(ez, Math.sin(lean)).normalize();
        const ezL = ez.clone().multiplyScalar(Math.cos(lean)).addScaledVector(ey, -Math.sin(lean)).normalize();
        m.makeBasis(ex, eyL, ezL).setPosition(xc + side * 0.098, y0, zFace + dir * 0.01);
        g.applyMatrix4(m);
        // makeBasis may mirror (ex x eyL vs ezL): fix winding if determinant < 0
        if (m.determinant() < 0) { flip(g); }
        g.computeVertexNormals();
        shade(g, () => [0.9, 0.86, 0.82]);
        uvShift(g, r() * 5, r() * 5);
        B.add('wood|int', g);
      }
    }
  }

  // ================================================================ iron: hoops on porch purlin joints, nails, hooks
  {
    const X = H.colX;
    const hoop = (x, y, z, rad, w = 0.035) => {
      res.iron.hoops.push(lathe([[rad + 0.002, -w / 2], [rad + 0.005, -w / 2 + 0.003], [rad + 0.005, w / 2 - 0.003], [rad + 0.002, w / 2]], 26, { capTop: false }).rotateZ(Math.PI / 2).translate(x, y, z));
    };
    const purY = (z) => H.purlins.find((p) => Math.abs(p.z - z) < 1e-6).y;
    for (const xf of [X[1], X[2]]) for (const dx of [-0.09, 0.09]) {
      hoop(xf + dx, purY(4.2), 4.2, S.R);                 // front eave purlin 廊桁
      hoop(xf + dx, purY(-4.2), -4.2, S.R);               // rear eave purlin
    }
    const xuan = roofInfo.xuanY;
    if (xuan) for (const zq of [3.0, 3.92]) for (const xf of [X[1], X[2]]) for (const dx of [-0.075, 0.075]) hoop(xf + dx, xuan, zq, 0.075, 0.03);
    // nail heads: 2 per fly-rafter head on the 眠檐, 1 per rafter on the 里口木
    for (const fh of roofInfo.flyHeads || []) {
      const mi = roofInfo['mian' + fh.sg];
      if (!mi) continue;
      for (const dx of [-0.018, 0.018]) res.iron.nails.push({ p: new V3(fh.x + dx, mi.y + 0.012, fh.sg * (mi.z + 0.02 * (r() - 0.5))), n: new V3(0, 1, fh.sg * S.FLY.slope).normalize() });
      // into the face of the 瓦口板 / 眠檐 edge (seen from the porch)
      res.iron.nails.push({ p: new V3(fh.x + (r() - 0.5) * 0.02, mi.y, fh.sg * (mi.z + 0.048)), n: new V3(0, 0, fh.sg) });
    }
    for (const x of roofInfo.rafterX || []) for (const sg of [1, -1]) {
      const zl = S.LIKOU.z1 + 0.001, yl = (S.T(S.LIKOU.z1) + S.flyBottom(S.LIKOU.z0)) / 2;
      res.iron.nails.push({ p: new V3(x + (r() - 0.5) * 0.03, yl + (r() - 0.5) * 0.01, sg * zl), n: new V3(0, 0, sg) });
    }
    // lantern hooks under the porch 轩梁 (forged S-hook from an eye plate)
    for (const xf of [X[1], X[2]]) {
      const z = 3.46, yb = 3.03 + 0.035 * Math.sin(Math.PI * ((z - 2.8) / 1.4));
      const pts = [];
      const cl = [[0, 0], [0, -0.05], [0.006, -0.08], [0.024, -0.098], [0.042, -0.09], [0.046, -0.07], [0.036, -0.058]];
      const g = loft(cl.map((p, i) => {
        const a = cl[Math.max(0, i - 1)], b = cl[Math.min(cl.length - 1, i + 1)];
        const d = new V3(b[0] - a[0], b[1] - a[1], 0).normalize();
        const ay = new V3(0, 0, 1), ax = new V3().crossVectors(ay, d).normalize();
        const circ = []; for (let k = 0; k < 8; k++) { const t = (k / 8) * Math.PI * 2; circ.push([0.0045 * Math.cos(t), 0.0045 * Math.sin(t)]); }
        return { c: new V3(xf + p[0], yb + p[1], z), ax, ay, pts: circ };
      }));
      res.iron.hoops.push(g);
      res.iron.hoops.push(boxMM(xf - 0.03, yb - 0.004, z - 0.02, xf + 0.03, yb + 0.002, z + 0.02, 0.002, 'x'));
      void pts;
    }
  }
  return res;
}

function flip(g) {
  const ng = g;
  for (const k of Object.keys(ng.attributes)) {
    const a = ng.attributes[k], s = a.itemSize, arr = a.array;
    for (let i = 0; i < a.count; i += 3) for (let j = 0; j < s; j++) { const t = arr[(i + 1) * s + j]; arr[(i + 1) * s + j] = arr[(i + 2) * s + j]; arr[(i + 2) * s + j] = t; }
    a.needsUpdate = true;
  }
}

/** domed nail head prototype (local y = shank axis outward) */
export function nailGeo() {
  const g = lathe([[0.0062, 0], [0.006, 0.0018], [0.0045, 0.0034], [0.0022, 0.0042], [0, 0.0045]], 10, { capBottom: false });
  return g;
}
