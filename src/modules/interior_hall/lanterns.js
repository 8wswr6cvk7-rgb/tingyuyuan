// interior_hall — lanterns: hexagonal 宫灯 (wooden frame, painted silk panels, dragon-head
// hooks with tassels) and porch 纱灯 (drum gauze lantern). Built as Groups with origin at the
// hook point (top of cord); everything hangs down along -Y.
import * as THREE from 'three';
import { Builder, M, V3, cbox, sweep, rod, lathe, shadeAway, prep, mergeGeometries } from './geom.js';

const lerp = (a, b, t) => a + (b - a) * t;

let _ts = 7;
const _tr = () => { _ts = (_ts * 16807) % 2147483647; return _ts / 2147483647; };
function tasselGeo(len = 0.22, r = 0.022, scale = 1) {
  // r3: knot (lathe) + a FRINGE of individual silk strands (no more solid cylinder): a dense inner core bundle
  // keeps it from reading see-through; ~90 strands hang from the binding, splay slightly, kink and end at uneven
  // lengths, with a little twist. Merged into one geometry.
  const parts = [lathe([[0, 0], [0.006, -0.002], [0.012, -0.01], [0.012, -0.022], [0.008, -0.03], [0.007, -0.04], [r * 0.5, -0.046], [r * 0.52, -0.056], [0, -0.058]], 14)];
  parts.push(lathe([[0, -0.05], [r * 0.4, -0.052], [r * 0.5, -0.05 - len * 0.5], [r * 0.35, -0.05 - len * 0.92], [0, -0.05 - len * 0.95]], 12));   // core
  const n = Math.max(12, Math.round((60 + 30 * (r / 0.022)) * scale));
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + _tr() * 0.3, rr = r * (0.42 + 0.12 * _tr());
    const L = len * (0.9 + 0.12 * _tr()), sp = r * (0.85 + 0.35 * _tr()), tw = 0.25 + 0.2 * _tr();
    const P = (t) => { const rad = lerp(rr, sp, Math.pow(t, 0.7)) + 0.0015 * Math.sin(t * 9 + i); const aa = a + tw * t; return V3(Math.cos(aa) * rad, -0.05 - L * t, Math.sin(aa) * rad); };
    parts.push(sweep([P(0), P(0.35), P(0.7), P(1)], { r: (t) => lerp(0.0011, 0.0007, t), radial: 3, step: 0.04 }));
  }
  for (const g of parts) prep(g);
  return mergeGeometries(parts, false);
}

/**
 * Palace lantern. cordLen from hook down to the crown top. Returns { group, lightPos (local), silkMeshes }.
 * mats: { frame, gilt, silk, tassel, cord }
 */
export function palaceLantern(cordLen = 1.35, tasselScale = 1) {
  const b = new Builder();
  const y0 = -cordLen;                 // crown top
  const R6 = 0.215;                    // body circumradius (corner posts)
  const hex = (r, a0 = 0) => [...Array(6)].map((_, i) => { const a = a0 + i * Math.PI / 3; return [Math.cos(a) * r, Math.sin(a) * r]; });
  // cord
  b.add('cord', rod([0, 0.02, 0], [0, y0 + 0.01, 0], 0.0035, 6));
  b.add('gilt', new THREE.TorusGeometry(0.012, 0.0025, 6, 16), M(0, y0 + 0.018, 0));
  // crown: gilt knob, hexagonal cap with ridges
  b.add('gilt', lathe([[0, 0.0], [0.016, 0.0], [0.022, -0.012], [0.018, -0.026], [0.03, -0.034], [0, -0.036]], 16), M(0, y0, 0));
  const cap = new THREE.CylinderGeometry(0.08, R6 + 0.02, 0.07, 6, 1); cap.rotateY(Math.PI / 6);
  b.add('frame', cap, M(0, y0 - 0.07, 0));
  const rim = new THREE.CylinderGeometry(R6 + 0.028, R6 + 0.028, 0.022, 6, 1); rim.rotateY(Math.PI / 6);
  b.add('frame', rim, M(0, y0 - 0.116, 0));
  // dragon-head hooks (挑头) from the crown corners, each with a tassel
  const tipPts = [];
  for (const [cx, cz] of hex(R6 + 0.025, 0)) {
    const a = Math.atan2(cz, cx), dx = Math.cos(a), dz = Math.sin(a);
    const P = (r, y) => V3(dx * r, y0 + y, dz * r);
    b.add('frame', sweep([P(R6 - 0.01, -0.105), P(R6 + 0.05, -0.098), P(R6 + 0.1, -0.075), P(R6 + 0.128, -0.05), P(R6 + 0.138, -0.066), P(R6 + 0.13, -0.08)],
      { r: (t) => lerp(0.012, 0.006, t), radial: 8, step: 0.012 }));
    b.add('gilt', lathe([[0, 0.012], [0.009, 0.006], [0.01, -0.004], [0, -0.012]], 10), M(dx * (R6 + 0.13), y0 - 0.085, dz * (R6 + 0.13)));
    tipPts.push([dx * (R6 + 0.13), y0 - 0.095, dz * (R6 + 0.13)]);
  }
  for (const [x, y, z] of tipPts) b.add('tassel', tasselGeo(0.2, 0.017, tasselScale), M(x, y, z));
  // body: top rail, corner posts, waist rail, bottom rail
  const bodyTop = y0 - 0.127, bodyBot = y0 - 0.56;
  for (const yy of [bodyTop - 0.012, bodyBot + 0.012]) {
    const r = new THREE.CylinderGeometry(R6 + 0.012, R6 + 0.012, 0.024, 6, 1, true); r.rotateY(Math.PI / 6);
    b.add('frame', r, M(0, yy, 0));
    const r2 = new THREE.CylinderGeometry(R6 + 0.012, R6 + 0.012, 0.004, 6, 1); r2.rotateY(Math.PI / 6);
    b.add('frame', r2, M(0, yy, 0));
  }
  for (const [x, z] of hex(R6, 0)) {
    b.add('frame', cbox(0.02, bodyTop - bodyBot, 0.02, 0.003, 'y'), M(x, (bodyTop + bodyBot) / 2, z, -Math.atan2(z, x)));
  }
  // fretwork bands (挂牙) just inside the top and bottom rails: thin bars
  for (let i = 0; i < 6; i++) {
    const a0 = i * Math.PI / 3, a1 = a0 + Math.PI / 3;
    const p0 = [Math.cos(a0) * R6, Math.sin(a0) * R6], p1 = [Math.cos(a1) * R6, Math.sin(a1) * R6];
    for (const yy of [bodyTop - 0.05, bodyBot + 0.05]) b.add('frame', rod([p0[0] * 0.995, yy, p0[1] * 0.995], [p1[0] * 0.995, yy, p1[1] * 0.995], 0.0035, 6));
  }
  // base: tapered hex skirt + knob + big tassel
  const skirt = new THREE.CylinderGeometry(R6 + 0.01, 0.1, 0.07, 6, 1); skirt.rotateY(Math.PI / 6);
  b.add('frame', skirt, M(0, bodyBot - 0.035, 0));
  b.add('gilt', lathe([[0, 0], [0.05, 0], [0.04, -0.03], [0.022, -0.05], [0.012, -0.07], [0, -0.075]], 16), M(0, bodyBot - 0.07, 0));
  b.add('tassel', tasselGeo(0.24, 0.03, tasselScale), M(0, bodyBot - 0.14, 0));
  // silk panels (6), uv: three designs repeated
  const silk = [];
  const sp = [], uvs = [], idx = [];
  const hT = bodyTop - 0.026, hB = bodyBot + 0.026;
  for (let i = 0; i < 6; i++) {
    const a0 = i * Math.PI / 3, a1 = a0 + Math.PI / 3, r = R6 - 0.004;
    const p0 = [Math.cos(a0) * r, Math.sin(a0) * r], p1 = [Math.cos(a1) * r, Math.sin(a1) * r];
    const base = sp.length / 3, u0 = (i % 3) / 3, u1 = u0 + 1 / 3;
    // slight inward 'billow' of the silk: 3 columns
    for (let c = 0; c <= 4; c++) for (let rr = 0; rr <= 1; rr++) {
      const t = c / 4, x = lerp(p0[0], p1[0], t), z = lerp(p0[1], p1[1], t), bil = 1 - 0.012 * Math.sin(Math.PI * t);
      sp.push(x * bil, rr ? hT : hB, z * bil); uvs.push(lerp(u1, u0, t) * 0.996 + 0.002, rr);
    }
    for (let c = 0; c < 4; c++) { const a = base + c * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }   // outward-facing (front side)
  }
  const sg = new THREE.BufferGeometry();
  sg.setAttribute('position', new THREE.Float32BufferAttribute(sp, 3));
  sg.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  sg.setIndex(idx); sg.computeVertexNormals();
  b.add('silkPalace', sg);
  void silk;
  return { builder: b, lightPos: new THREE.Vector3(0, (bodyTop + bodyBot) / 2, 0), bottomY: bodyBot - 0.075 };
}

/** Porch drum gauze lantern (纱灯). mats { lacquer, silk, tassel, cord, gilt } */
export function drumLantern(mats, cordLen = 1.1, tasselScale = 1) {
  const g = new THREE.Group();
  const b = new Builder();
  const y0 = -cordLen;
  b.add('lacquer', rod([0, 0.02, 0], [0, y0 + 0.01, 0], 0.003, 6));
  b.add('lacquer', new THREE.TorusGeometry(0.01, 0.0022, 6, 14), M(0, 0.01, 0, 0, Math.PI / 2));
  // top cap
  b.add('lacquer', lathe([[0, 0], [0.02, 0], [0.03, -0.012], [0.15, -0.03], [0.168, -0.036], [0.168, -0.046], [0.0, -0.046]], 28, { sharp: [5] }), M(0, y0, 0));
  b.add('lacquer', lathe([[0, 0.02], [0.012, 0.016], [0.014, 0.004], [0, 0]], 12), M(0, y0, 0));
  const top = y0 - 0.046, H = 0.40, bot = top - H;
  // gauze drum (slight barrel)
  const prof = []; for (let i = 0; i <= 12; i++) { const t = i / 12; prof.push([0.155 + 0.018 * Math.sin(Math.PI * t), bot + t * H]); }
  const silkGeo = lathe(prof, 40);
  const silkMesh = new THREE.Mesh(silkGeo, mats.silk);
  silkMesh.userData.noCastShadow = true; silkMesh.userData.noAO = true;
  g.add(silkMesh);
  // rings at top/bottom + thin ribs
  b.add('lacquer', new THREE.TorusGeometry(0.157, 0.008, 6, 48), M(0, top - 0.004, 0, 0, Math.PI / 2));
  b.add('lacquer', new THREE.TorusGeometry(0.157, 0.008, 6, 48), M(0, bot + 0.004, 0, 0, Math.PI / 2));
  // r3: 12 thin split-bamboo ribs following the barrel just outside the gauze (they print dark through the lit silk)
  for (let k = 0; k < 12; k++) {
    const a = (k / 12) * Math.PI * 2 + 0.13, c = Math.cos(a), s = Math.sin(a), pts = [];
    for (let i = 0; i <= 6; i++) { const t = i / 6, r = 0.155 + 0.018 * Math.sin(Math.PI * t) + 0.0028; pts.push(V3(c * r, bot + 0.006 + t * (H - 0.012), s * r)); }
    b.add('lacquer', sweep(pts, { r: [0.0022, 0.0035], radial: 6, step: 0.02, up: V3(c, 0, s), caps: false }));
  }
  // bottom cap + tassel
  b.add('lacquer', lathe([[0, -0.03], [0.04, -0.028], [0.15, -0.012], [0.165, -0.004], [0.165, 0.004], [0, 0.004]], 28, { sharp: [3] }), M(0, bot, 0));
  b.add('lacquer', lathe([[0, 0], [0.02, 0], [0.016, -0.02], [0, -0.03]], 12), M(0, bot - 0.028, 0));
  b.add('tassel', tasselGeo(0.13, 0.02, tasselScale), M(0, bot - 0.055, 0));
  const lightPos = new THREE.Vector3(0, bot + 0.1, 0);   // the candle stands on the bottom plate: the cap shades the ceiling
  for (const key of b.keys()) {
    const geo = b.merged(key);
    shadeAway(geo, lightPos);            // frame faces next to the hidden flame must not catch its light
    const m = new THREE.Mesh(geo, mats[key]);
    m.userData.noCastShadow = true;      // the lantern's own light source is inside it
    g.add(m);
  }
  return { group: g, lightPos, silk: [silkMesh] };
}

/**
 * r5 (art#12): 灯台 — a Ming floor lamp stand: crossed 墩子 feet with 站牙 spandrels, a square post, a tray carrying a
 * square gauze 灯罩 (wooden frame, four gauze panels) with a candle inside. Origin = floor centre. The candle's lamp
 * (added by the caller at lightPos) stands NEAR the front lattice, so the paper bake (hall_joinery) gets a real
 * fall-off across the leaves and the frame / open leaves print on the paper. mats: { wood, shade, metal, candle }.
 * Returns { group, lightPos (local), shade: [mesh] }.
 */
export function dengtai(mats) {
  const g = new THREE.Group();
  const b = new Builder({}, ['wood'], { uvScale: { wood: [0.3, 1.6] } });
  const H = 1.30;
  // crossed feet with shaped (cut-back) ends
  for (const ry of [0, Math.PI / 2]) {
    b.add('wood', cbox(0.36, 0.046, 0.052, 0.006, 'x'), M(0, 0.023, 0, ry));
    for (const s of [-1, 1]) b.add('wood', cbox(0.05, 0.02, 0.056, 0.006, 'x'), M(s * 0.16, 0.01, 0, ry));
  }
  // 站牙: four spandrels steadying the post
  const sp = new THREE.Shape(); sp.moveTo(0, 0); sp.lineTo(0.075, 0); sp.quadraticCurveTo(0.03, 0.02, 0.022, 0.06); sp.quadraticCurveTo(0.014, 0.09, 0, 0.11); sp.closePath();
  for (let k = 0; k < 4; k++) {
    const a = k * Math.PI / 2, ex = extrudeShape(sp, 0.012);
    b.add('wood', ex, M(Math.cos(a) * 0.017, 0.046, -Math.sin(a) * 0.017, a));
  }
  // post, collar, tray with a raised lip
  b.add('wood', cbox(0.034, H - 0.046, 0.034, 0.005, 'y'), M(0, 0.046 + (H - 0.046) / 2, 0));
  b.add('wood', cbox(0.05, 0.02, 0.05, 0.005, 'y'), M(0, H - 0.03, 0));
  b.add('wood', cbox(0.17, 0.016, 0.17, 0.004, 'x'), M(0, H + 0.008, 0));
  for (const s of [-1, 1]) {
    b.add('wood', cbox(0.17, 0.012, 0.01, 0.002, 'x'), M(0, H + 0.022, s * 0.08));
    b.add('wood', cbox(0.01, 0.012, 0.15, 0.002, 'z'), M(s * 0.08, H + 0.022, 0));
  }
  // shade: wooden frame + four gauze panels; candle on a pricket inside
  const S0 = H + 0.03, SH = 0.26, sw = 0.19;
  for (const [x, z] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) b.add('wood', cbox(0.009, SH, 0.009, 0.002, 'y'), M(x * sw / 2, S0 + SH / 2, z * sw / 2));
  for (const y of [S0 + 0.005, S0 + SH - 0.005]) for (const s of [-1, 1]) {
    b.add('wood', cbox(sw + 0.009, 0.01, 0.009, 0.002, 'x'), M(0, y, s * sw / 2));
    b.add('wood', cbox(0.009, 0.01, sw + 0.009, 0.002, 'z'), M(s * sw / 2, y, 0));
  }
  b.add('metal', lathe([[0, 0], [0.026, 0], [0.028, 0.004], [0.012, 0.01], [0.008, 0.03], [0, 0.032]], 16), M(0, H + 0.016, 0));
  b.add('candle', lathe([[0, 0], [0.012, 0], [0.0115, 0.075], [0.009, 0.08], [0, 0.079]], 16), M(0, H + 0.046, 0));
  const pan = [];
  for (let k = 0; k < 4; k++) {
    const p = new THREE.PlaneGeometry(sw - 0.006, SH - 0.012, 1, 1);
    const a = k * Math.PI / 2;
    p.applyMatrix4(M(Math.sin(a) * (sw / 2 - 0.001), S0 + SH / 2, Math.cos(a) * (sw / 2 - 0.001), a));
    pan.push(p);
  }
  const shadeGeo = mergeGeometries(pan.map((p) => { p.deleteAttribute('normal'); p.computeVertexNormals(); return p; }), false);
  const shade = new THREE.Mesh(shadeGeo, mats.shade);
  shade.name = 'ih_dengtai_shade';
  shade.userData.noCastShadow = true; shade.userData.noAO = true;
  g.add(shade);
  const lightPos = new THREE.Vector3(0, H + 0.14, 0);
  for (const key of b.keys()) {
    const geo = b.merged(key);
    if (key !== 'wood') shadeAway(geo, lightPos);
    const m = new THREE.Mesh(geo, mats[key]);
    m.name = 'ih_dengtai_' + key;
    if (key !== 'wood') m.userData.noCastShadow = true;
    g.add(m);
  }
  return { group: g, lightPos, shade: [shade] };
}
function extrudeShape(shape, depth) {
  const gg = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: true, bevelThickness: 0.001, bevelSize: 0.0009, bevelSegments: 1, curveSegments: 8 });
  gg.translate(0, 0, -depth / 2);
  return gg;
}
