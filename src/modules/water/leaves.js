// What floats on the pond in the 梅雨 season: fallen leaves (old camphor leaves turning red / yellow / brown,
// yellowed willow and bamboo leaves, the odd red maple and small zelkova leaf), petals (scarlet pomegranate,
// browning gardenia, a few lotus petals near the bed), and fine debris (twig bits, dead pine-needle pairs, bud
// scales / seed husks, torn leaf fragments, a clump of specks, a down feather). Canvas-painted 4x4 atlas,
// ONE InstancedMesh (one draw call). Free drifters move with the wind, turn slowly and catch on banks and pads;
// older, waterlogged pieces lie stranded in drifts along the shore and in the downwind bays (round 4: the pond
// surface is no longer clinically clean).
import * as THREE from 'three';
import { signedDistPolygon, pointInPolygon } from '../../core/util.js';

// kinds = atlas cells (row-major, canvas row 0 at the top)
const K = {
  CAMPHOR_RED: 0, CAMPHOR_YEL: 1, WILLOW: 2, MAPLE: 3,
  CAMPHOR_OLD: 4, POMEGRANATE: 5, GARDENIA: 6, LOTUS: 7,
  TWIG: 8, NEEDLES: 9, HUSKS: 10, BAMBOO: 11,
  FRAGMENT: 12, SPECKS: 13, FEATHER: 14, ZELKOVA: 15,
};
// size range (m, the quad edge), cup (curl scale), floater colour range
const KIND = [
  { size: [0.08, 0.12], cup: [0.7, 1.4] }, { size: [0.08, 0.12], cup: [0.7, 1.4] }, { size: [0.09, 0.13], cup: [0.4, 1.0] }, { size: [0.08, 0.11], cup: [0.6, 1.2] },
  { size: [0.07, 0.10], cup: [0.3, 0.9] }, { size: [0.036, 0.048], cup: [1.4, 2.6] }, { size: [0.05, 0.066], cup: [1.2, 2.2] }, { size: [0.10, 0.125], cup: [2.2, 3.2] },
  { size: [0.04, 0.10], cup: [0.0, 0.2] }, { size: [0.08, 0.12], cup: [0.0, 0.3] }, { size: [0.016, 0.024], cup: [0.0, 0.3] }, { size: [0.09, 0.13], cup: [0.5, 1.2] },
  { size: [0.022, 0.04], cup: [0.2, 0.8] }, { size: [0.03, 0.05], cup: [0.0, 0.2] }, { size: [0.026, 0.04], cup: [0.6, 1.4] }, { size: [0.03, 0.05], cup: [0.6, 1.3] },
];

function paintAtlas() {
  const S = 1024, c = document.createElement('canvas'); c.width = c.height = S;
  const g = c.getContext('2d');
  g.clearRect(0, 0, S, S);
  const cell = S / 4;
  let seed = 1;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
  const at = (k, fn) => { g.save(); g.translate((k % 4 + 0.5) * cell, (Math.floor(k / 4) + 0.5) * cell); fn(); g.restore(); };
  const spots = (n, r, col, w = 0.8, h = 0.9) => {
    for (let i = 0; i < n; i++) {
      const x = (rnd() - 0.5) * cell * w, y = (rnd() - 0.5) * cell * h, rr = 2 + rnd() * r;
      g.fillStyle = col; g.globalAlpha = 0.2 + 0.4 * rnd();
      g.beginPath(); g.ellipse(x, y, rr, rr * (0.5 + 0.4 * rnd()), rnd() * 3, 0, Math.PI * 2); g.fill();
    }
    g.globalAlpha = 1;
  };
  const veins = (col, L, W, n, lw = 1.0) => {
    g.strokeStyle = col; g.lineWidth = 2.0;
    g.beginPath(); g.moveTo(0, L * 0.98); g.lineTo(0, -L * 0.95); g.stroke();
    g.lineWidth = lw;
    for (let i = 1; i <= n; i++) {
      const y = L * 0.8 - i * (1.6 * L / (n + 1));
      for (const s of [1, -1]) { g.beginPath(); g.moveTo(0, y); g.quadraticCurveTo(s * W * 0.5, y - L * 0.12, s * W * 0.95, y - L * 0.3); g.stroke(); }
    }
  };
  // elliptic / lanceolate blade, acuminate tip; petiole at +y (canvas down = local +z)
  const ell = (w, h, tip) => { g.beginPath(); g.moveTo(0, h); g.bezierCurveTo(w * 1.25, h * 0.55, w * 1.1, -h * 0.45, 0, -h - tip); g.bezierCurveTo(-w * 1.1, -h * 0.45, -w * 1.25, h * 0.55, 0, h); g.closePath(); };
  const fillGrad = (a, b, cc, w) => { const grd = g.createLinearGradient(-w, 0, w, 0); grd.addColorStop(0, a); grd.addColorStop(0.5, b); grd.addColorStop(1, cc); g.fillStyle = grd; g.fill(); };
  const holes = (n, r, w = 0.5, h = 0.7) => {          // decay / insect holes (cut out of the alpha)
    g.save(); g.globalCompositeOperation = 'destination-out';
    for (let i = 0; i < n; i++) { g.beginPath(); g.ellipse((rnd() - 0.5) * cell * w, (rnd() - 0.5) * cell * h, 2 + rnd() * r, 2 + rnd() * r * 0.7, rnd() * 3, 0, Math.PI * 2); g.fill(); }
    g.restore();
  };
  const leaf = (k, w, h, tip, cols, vein, sp, opts = {}) => at(k, () => {
    if (opts.rot) g.rotate(opts.rot);
    ell(w, h, tip); fillGrad(cols[0], cols[1], cols[2], w);
    g.save(); g.clip(); spots(sp.n, sp.r, sp.col); if (opts.edge) { g.strokeStyle = opts.edge; g.lineWidth = opts.edgeW || 10; ell(w, h, tip); g.stroke(); } g.restore();
    veins(vein, h, w, opts.nv || 5);
    if (opts.holes) holes(opts.holes, opts.holeR || 7);
  });
  // row 0
  leaf(K.CAMPHOR_RED, cell * 0.23, cell * 0.36, cell * 0.08, ['#5e2410', '#7a3417', '#5a2a12'], 'rgba(40,14,6,0.6)', { n: 18, r: 11, col: '#2a1408' });
  leaf(K.CAMPHOR_YEL, cell * 0.22, cell * 0.36, cell * 0.08, ['#7d6420', '#8f7426', '#6c5418'], 'rgba(60,40,12,0.55)', { n: 16, r: 10, col: '#4a3410' }, { edge: 'rgba(90,40,14,0.55)', edgeW: 9 });
  leaf(K.WILLOW, cell * 0.075, cell * 0.43, cell * 0.04, ['#77722a', '#8a8232', '#6d6824'], 'rgba(60,52,16,0.5)', { n: 6, r: 4, col: '#45401a' }, { rot: 0.62, nv: 7 });
  at(K.MAPLE, () => {   // palmate, 5-7 lobes, serrated, middle lobe longest, deep red
    g.translate(0, cell * 0.05);
    const lobes = [[-90, 0.42, 26], [-38, 0.37, 24], [-142, 0.37, 24], [8, 0.24, 20], [172, 0.24, 20], [40, 0.12, 14], [140, 0.12, 14]];
    const rAt = (deg) => {
      let r = 0.1;
      for (const [a, L, w] of lobes) { const d = ((deg - a + 540) % 360) - 180; const kk = 1 - (d / w) * (d / w); if (kk > 0) r = Math.max(r, 0.1 + (L - 0.1) * Math.pow(kk, 0.7)); }
      return r * (1 + 0.035 * Math.sin(deg * Math.PI / 180 * 46));
    };
    g.beginPath();
    for (let i = 0; i <= 360; i++) { const deg = -90 + i, rr = rAt(deg) * cell; const x = Math.cos(deg * Math.PI / 180) * rr, y = Math.sin(deg * Math.PI / 180) * rr; if (i === 0) g.moveTo(x, y); else g.lineTo(x, y); }
    g.closePath();
    const grd = g.createRadialGradient(0, 0, 4, 0, 0, cell * 0.42); grd.addColorStop(0, '#5a1a0e'); grd.addColorStop(0.6, '#6e2414'); grd.addColorStop(1, '#5c2a12');
    g.fillStyle = grd; g.fill();
    g.save(); g.clip(); spots(14, 7, 'rgba(40,16,6,0.9)'); g.restore();
    g.strokeStyle = 'rgba(40,12,5,0.6)'; g.lineWidth = 1.4;
    for (const [a, L] of lobes) { g.beginPath(); g.moveTo(0, 0); g.lineTo(Math.cos(a * Math.PI / 180) * L * cell * 0.92, Math.sin(a * Math.PI / 180) * L * cell * 0.92); g.stroke(); }
    g.strokeStyle = 'rgba(70,40,14,0.9)'; g.lineWidth = 3; g.beginPath(); g.moveTo(0, 0); g.quadraticCurveTo(cell * 0.03, cell * 0.2, -cell * 0.02, cell * 0.38); g.stroke();
  });
  // row 1
  leaf(K.CAMPHOR_OLD, cell * 0.22, cell * 0.35, cell * 0.07, ['#3e2a16', '#4c3219', '#3a2814'], 'rgba(24,14,6,0.65)', { n: 26, r: 12, col: '#1e1208' }, { holes: 9, holeR: 9, rot: -0.3 });
  at(K.POMEGRANATE, () => {   // crumpled obovate petal, scarlet-orange, wavy margin
    g.rotate(0.4);
    g.beginPath();
    for (let i = 0; i <= 120; i++) {
      const a = i / 120 * Math.PI * 2, base = 0.30 + 0.12 * Math.cos(a + Math.PI / 2) - 0.06 * Math.cos(2 * a);
      const r = cell * base * (1 + 0.07 * Math.sin(a * 9) + 0.04 * Math.sin(a * 17 + 1));
      const x = Math.cos(a) * r * 0.92, y = Math.sin(a) * r;
      if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
    }
    g.closePath();
    const grd = g.createRadialGradient(0, cell * 0.25, 4, 0, 0, cell * 0.42); grd.addColorStop(0, '#b0461c'); grd.addColorStop(0.35, '#b8301a'); grd.addColorStop(1, '#8e2412');
    g.fillStyle = grd; g.fill();
    g.save(); g.clip();
    g.strokeStyle = 'rgba(90,16,8,0.45)'; g.lineWidth = 1.6;   // crumple creases
    for (let i = 0; i < 26; i++) { const x0 = (rnd() - 0.5) * cell * 0.6; g.beginPath(); g.moveTo(x0, cell * 0.3); g.bezierCurveTo(x0 + (rnd() - 0.5) * 40, cell * 0.05, x0 + (rnd() - 0.5) * 60, -cell * 0.1, x0 + (rnd() - 0.5) * 50, -cell * 0.35); g.stroke(); }
    g.strokeStyle = 'rgba(230,110,70,0.25)'; g.lineWidth = 2.5;
    for (let i = 0; i < 10; i++) { const x0 = (rnd() - 0.5) * cell * 0.5; g.beginPath(); g.moveTo(x0, cell * 0.25); g.quadraticCurveTo(x0 + (rnd() - 0.5) * 50, 0, x0 + (rnd() - 0.5) * 40, -cell * 0.3); g.stroke(); }
    spots(10, 6, '#5a1006');
    g.restore();
  });
  at(K.GARDENIA, () => {   // obovate-oblong cream petal, browning from the margin (gardenia petals brown within a day)
    g.rotate(-0.5);
    const w = cell * 0.2, h = cell * 0.4;
    g.beginPath(); g.moveTo(0, h); g.bezierCurveTo(w * 0.9, h * 0.6, w * 1.3, -h * 0.5, w * 0.2, -h); g.quadraticCurveTo(0, -h * 1.05, -w * 0.2, -h); g.bezierCurveTo(-w * 1.3, -h * 0.5, -w * 0.9, h * 0.6, 0, h); g.closePath();
    const grd = g.createLinearGradient(0, h, 0, -h); grd.addColorStop(0, '#c8bc92'); grd.addColorStop(0.3, '#dcd4b8'); grd.addColorStop(1, '#d8cfae');
    g.fillStyle = grd; g.fill();
    g.save(); g.clip();
    g.strokeStyle = 'rgba(120,84,40,0.75)'; g.lineWidth = 16; g.stroke();
    g.strokeStyle = 'rgba(96,64,28,0.8)'; g.lineWidth = 6; g.stroke();
    spots(8, 9, '#8a6a3a', 0.4, 0.8);
    g.strokeStyle = 'rgba(150,130,90,0.35)'; g.lineWidth = 1;
    for (let i = -3; i <= 3; i++) { g.beginPath(); g.moveTo(i * 3, h); g.quadraticCurveTo(i * w * 0.25, 0, i * w * 0.2, -h); g.stroke(); }
    g.restore();
  });
  at(K.LOTUS, () => {      // boat-shaped lotus petal: white base, pink tip, fine parallel veins
    g.rotate(0.15);
    const w = cell * 0.2, h = cell * 0.45;
    g.beginPath(); g.moveTo(0, h); g.bezierCurveTo(w * 1.2, h * 0.5, w * 1.15, -h * 0.55, 0, -h); g.bezierCurveTo(-w * 1.15, -h * 0.55, -w * 1.2, h * 0.5, 0, h); g.closePath();
    const grd = g.createLinearGradient(0, h, 0, -h); grd.addColorStop(0, '#d8d0c0'); grd.addColorStop(0.45, '#dcc4c0'); grd.addColorStop(0.8, '#cc8a9a'); grd.addColorStop(1, '#b85c76');
    g.fillStyle = grd; g.fill();
    g.save(); g.clip();
    g.strokeStyle = 'rgba(150,70,90,0.28)'; g.lineWidth = 1;
    for (let i = -8; i <= 8; i++) { g.beginPath(); g.moveTo(i * 2, h); g.bezierCurveTo(i * w * 0.12, h * 0.3, i * w * 0.12, -h * 0.4, i * 1.5, -h); g.stroke(); }
    g.strokeStyle = 'rgba(110,80,50,0.5)'; g.lineWidth = 7; g.beginPath(); g.moveTo(-w * 1.2, h * 0.2); g.bezierCurveTo(-w * 1.1, -h * 0.3, -w * 0.4, -h * 0.85, 0, -h); g.stroke();   // a bruised margin
    g.restore();
  });
  // row 2: fine debris
  at(K.TWIG, () => {
    g.rotate(-0.78);
    g.lineCap = 'round';
    g.strokeStyle = '#3e3024'; g.lineWidth = 7;
    g.beginPath(); g.moveTo(-cell * 0.46, cell * 0.02); g.quadraticCurveTo(0, -cell * 0.05, cell * 0.46, cell * 0.01); g.stroke();
    g.lineWidth = 4; g.beginPath(); g.moveTo(cell * 0.05, -cell * 0.02); g.lineTo(cell * 0.18, -cell * 0.13); g.stroke();   // side stub
    g.strokeStyle = 'rgba(120,100,80,0.6)'; g.lineWidth = 1.2;
    for (let i = 0; i < 9; i++) { const x = -cell * 0.42 + i * cell * 0.1; g.beginPath(); g.moveTo(x, -1); g.lineTo(x + 9, -2); g.stroke(); }
    g.fillStyle = '#2a2018'; g.beginPath(); g.ellipse(-cell * 0.1, -cell * 0.005, 5, 4.5, 0, 0, Math.PI * 2); g.fill();      // node
  });
  at(K.NEEDLES, () => {   // dead pine needle pair with its sheath
    g.rotate(-0.8); g.lineCap = 'round';
    g.strokeStyle = '#7a5326'; g.lineWidth = 3;
    g.beginPath(); g.moveTo(-cell * 0.45, 0); g.quadraticCurveTo(0, -cell * 0.02, cell * 0.45, -cell * 0.06); g.stroke();
    g.strokeStyle = '#6a4620';
    g.beginPath(); g.moveTo(-cell * 0.45, 0); g.quadraticCurveTo(0, cell * 0.05, cell * 0.43, cell * 0.08); g.stroke();
    g.strokeStyle = '#3a2814'; g.lineWidth = 6; g.beginPath(); g.moveTo(-cell * 0.47, 0); g.lineTo(-cell * 0.4, 0); g.stroke();
  });
  at(K.HUSKS, () => {     // bud scales / seed husks: small brown crescents and ovals
    for (let i = 0; i < 7; i++) {
      const x = (rnd() - 0.5) * cell * 0.7, y = (rnd() - 0.5) * cell * 0.7, r = cell * (0.06 + rnd() * 0.07), a = rnd() * 6;
      g.fillStyle = ['#5a4024', '#6e4e2a', '#3e2c18', '#7a5a34'][i % 4];
      g.beginPath(); g.ellipse(x, y, r, r * (0.45 + rnd() * 0.3), a, 0, Math.PI * 2); g.fill();
      g.fillStyle = 'rgba(30,20,10,0.5)'; g.beginPath(); g.ellipse(x + r * 0.2 * Math.cos(a), y + r * 0.2 * Math.sin(a), r * 0.6, r * 0.2, a, 0, Math.PI * 2); g.fill();
    }
  });
  leaf(K.BAMBOO, cell * 0.06, cell * 0.44, cell * 0.05, ['#8a7c3e', '#9a8a4a', '#7c6e34'], 'rgba(70,60,24,0.35)', { n: 5, r: 4, col: '#5a4a1e' }, { rot: -0.75, nv: 0 });
  // row 3
  at(K.FRAGMENT, () => {  // torn piece of a brown leaf with part of the midrib
    g.rotate(0.3);
    g.beginPath();
    const pts = [[-0.32, -0.2], [-0.05, -0.38], [0.22, -0.28], [0.36, 0.02], [0.18, 0.12], [0.28, 0.3], [-0.06, 0.36], [-0.3, 0.14]];
    pts.forEach(([x, y], i) => { const px = x * cell * (0.9 + 0.2 * rnd()), py = y * cell * (0.9 + 0.2 * rnd()); if (i === 0) g.moveTo(px, py); else g.lineTo(px, py); });
    g.closePath(); fillGrad('#4a3018', '#5a3a1c', '#46301a', cell * 0.3);
    g.save(); g.clip(); spots(12, 7, '#24160a'); g.restore();
    g.strokeStyle = 'rgba(30,18,8,0.7)'; g.lineWidth = 2.5; g.beginPath(); g.moveTo(-cell * 0.1, cell * 0.36); g.lineTo(cell * 0.05, -cell * 0.36); g.stroke();
  });
  at(K.SPECKS, () => {    // a clump of fine specks (pollen / seed coats / sooty dust) held together by the surface film
    for (let i = 0; i < 90; i++) {
      const a = rnd() * 6.283, rr = Math.pow(rnd(), 0.7) * cell * 0.42, x = Math.cos(a) * rr, y = Math.sin(a) * rr * 0.75;
      const r = 1.6 + rnd() * 3.2;
      g.fillStyle = rnd() < 0.3 ? '#a08a52' : rnd() < 0.5 ? '#3a2e20' : '#5e4c32';
      g.beginPath(); g.ellipse(x, y, r, r * (0.6 + 0.4 * rnd()), rnd() * 3, 0, Math.PI * 2); g.fill();
    }
  });
  at(K.FEATHER, () => {   // small grey down feather: rachis and wispy barbs (cut out by the alpha test)
    g.rotate(0.9); g.lineCap = 'round';
    g.strokeStyle = '#9a968c'; g.lineWidth = 3; g.beginPath(); g.moveTo(0, cell * 0.42); g.quadraticCurveTo(cell * 0.03, 0, 0, -cell * 0.36); g.stroke();
    g.lineWidth = 2;
    for (let i = 0; i < 46; i++) {
      const t = i / 46, y = cell * (0.3 - 0.64 * t), s = i % 2 ? 1 : -1, L = cell * (0.12 + 0.2 * Math.sin(Math.PI * Math.min(1, t * 1.15)));
      g.strokeStyle = t < 0.25 ? '#b4b0a6' : '#a8a49a';
      g.beginPath(); g.moveTo(0, y); g.quadraticCurveTo(s * L * 0.5, y - L * 0.15 + (rnd() - 0.5) * 8, s * L, y - L * 0.5 + (rnd() - 0.5) * 16); g.stroke();
    }
  });
  leaf(K.ZELKOVA, cell * 0.2, cell * 0.33, cell * 0.06, ['#5e4020', '#6a4a24', '#58401e'], 'rgba(36,22,8,0.6)', { n: 14, r: 7, col: '#2a1a0a' }, { nv: 8, rot: 0.5 });

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8;
  return tex;
}

// Besides the free drifters, older pieces lie stranded in small drifts along the shore: against the revetment
// blocks, in the bays between bank stones and under the rocks (breaks the clean CG line where water meets stone),
// and fine debris collects on the downwind shores. They are placed once the rain-occlusion map exists (nothing
// solid above them).
export function createLeaves(ctx, root, { field, waterY, reflection, count: nFree = 34, stranded: nStr = 0, fine: nFine = 0, contactAt = null }) {
  const { layout } = ctx;
  const count = nFree + nStr + nFine;
  const tex = paintAtlas();
  // slightly cupped quad, 6x6 grid, local x = width, z = length (petiole at +z); per-instance cup / twist in the VS
  const g = new THREE.PlaneGeometry(1, 1, 6, 6); g.rotateX(-Math.PI / 2);
  const mat = new THREE.MeshStandardMaterial({ map: tex, alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.38, metalness: 0, envMapIntensity: 1.0 });
  mat.name = 'water-leaf';
  const aCell = new THREE.InstancedBufferAttribute(new Float32Array(count * 2), 2);
  const aShape = new THREE.InstancedBufferAttribute(new Float32Array(count * 2), 2);   // x: cup scale, y: twist
  g.setAttribute('aCell', aCell);
  g.setAttribute('aShape', aShape);
  // r7 s3 W4 (PT only, never read by the live shader): the atlas cell pre-scaled to uv units (aCell x 0.25), so the photo
  // build (photomode/diet.js splitAtlasCells, material.userData.pmInstUV) traces one leaf per card instead of the whole atlas
  const aCellPT = new THREE.InstancedBufferAttribute(new Float32Array(count * 2), 2);
  g.setAttribute('aCellPT', aCellPT);
  mat.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec2 aCell;\nattribute vec2 aShape;')
      .replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>
  // cupped / twisted blade: y = c (0.132 x^2 + 0.03 z^2) + t x z  (unit quad), analytic normal
  objectNormal = normalize( vec3( - ( aShape.x * 0.264 * position.x + aShape.y * position.z ), 1.0, - ( aShape.x * 0.06 * position.z + aShape.y * position.x ) ) );`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
  transformed.y = aShape.x * ( 0.132 * position.x * position.x + 0.03 * position.z * position.z ) + aShape.y * position.x * position.z;`)
      .replace('#include <uv_vertex>', '#include <uv_vertex>\n#ifdef USE_MAP\n vMapUv = uv * 0.25 + aCell * 0.25;\n#endif');
  };
  mat.customProgramCacheKey = () => 'water-leaf-v2';
  mat.userData.pmInstUV = { attr: 'aCellPT', scale: 0.25 };   // r7 s3 W4 (photomode/diet.js; ?pmcellsplit=0 = whole atlas)
  // thin sheets: light from the far side shows through (petals and leaves floating in sun / under lanterns, CONTRACT 11.8)
  if (ctx.mats?.upgrade) ctx.mats.upgrade(mat, { sss: { mode: 'sheet', color: 0xf0d8a0, strength: 0.55 } });
  mat.userData.translucency = 0.4;
  const mesh = new THREE.InstancedMesh(g, mat, count);
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.frustumCulled = false;
  mesh.name = 'pond-leaves';
  mesh.userData.taaLayer = true;                // drifting content: TAA transient layer (CONTRACT 11.3)
  ctx.tag(mesh, { noAO: true, noRainOcc: true, noCastShadow: true });
  root.add(mesh);
  reflection?.addOwn(mesh);

  const r = ctx.rand(777);
  const lotus = layout.AQUATIC.lotus;
  let leaves = [];   // r7 s3 parity 11-09: let (pinned() swaps it)
  const pickKind = (table) => { let s = 0; for (const [, w] of table) s += w; let u = r() * s; for (const [k, w] of table) { if ((u -= w) <= 0) return k; } return table[0][0]; };
  const FREE = [[K.CAMPHOR_RED, 5], [K.CAMPHOR_YEL, 4], [K.WILLOW, 5], [K.MAPLE, 2], [K.CAMPHOR_OLD, 3], [K.POMEGRANATE, 6], [K.GARDENIA, 3], [K.LOTUS, 2], [K.BAMBOO, 2], [K.TWIG, 1], [K.FEATHER, 1]];
  const STRAND = [[K.CAMPHOR_RED, 6], [K.CAMPHOR_YEL, 5], [K.WILLOW, 5], [K.MAPLE, 1.5], [K.CAMPHOR_OLD, 6], [K.POMEGRANATE, 2.5], [K.GARDENIA, 1.5], [K.BAMBOO, 3], [K.ZELKOVA, 2], [K.FRAGMENT, 2]];
  const FINE = [[K.TWIG, 3], [K.NEEDLES, 3], [K.HUSKS, 6], [K.FRAGMENT, 4], [K.SPECKS, 5], [K.ZELKOVA, 1.5], [K.POMEGRANATE, 1], [K.FEATHER, 0.3]];
  const col = new THREE.Color();
  const setup = (i, kind, colour) => {
    const kd = KIND[kind];
    aCell.setXY(i, kind % 4, 3 - Math.floor(kind / 4));
    aCellPT.setXY(i, (kind % 4) * 0.25, (3 - Math.floor(kind / 4)) * 0.25);
    aShape.setXY(i, r.range(kd.cup[0], kd.cup[1]), r.range(-0.12, 0.12) * (kd.cup[1] > 0.5 ? 1 : 0.3));
    mesh.setColorAt(i, col.setScalar(colour));
    return r.range(kd.size[0], kd.size[1]);
  };
  // free drifters: the prevailing wind has pushed more of them toward the downwind half of the pond
  const W0 = ctx.env.uniforms.uWind.value, w0l = Math.hypot(W0.x, W0.y) || 1;
  const wdx = W0.x / w0l, wdz = W0.y / w0l;
  const pr0 = Math.min(field.minX * wdx, field.maxX * wdx) + Math.min(field.minZ * wdz, field.maxZ * wdz);
  const pr1 = Math.max(field.minX * wdx, field.maxX * wdx) + Math.max(field.minZ * wdz, field.maxZ * wdz);
  for (let i = 0; i < nFree; i++) {
    const kind = pickKind(FREE);
    let x = 0, z = 0;
    for (let k = 0; k < 200; k++) {
      x = r.range(field.minX, field.maxX); z = r.range(field.minZ, field.maxZ);
      if (r() > 0.3 + 0.7 * ((x * wdx + z * wdz) - pr0) / Math.max(1e-3, pr1 - pr0)) continue;
      const dl = signedDistPolygon(x, z, lotus);
      // lotus petals stay near the bed they fell from; everything else away from it
      if (field.depthAt(x, z) > 0.15 && (kind === K.LOTUS ? dl > 0.1 && dl < 1.6 : dl > 0.2)) break;
    }
    const size = setup(i, kind, kind === K.LOTUS || kind === K.GARDENIA || kind === K.POMEGRANATE ? r.range(0.85, 1.0) : r.range(0.85, 1.0));
    leaves.push({ x, z, a: r() * Math.PI * 2, va: r.range(-0.08, 0.08), size, kind, ph: r() * 10, vx: 0, vz: 0 });
  }
  // stranded drifts and fine debris (positions found lazily, see placeStranded); waterlogged = darker
  for (let i = nFree; i < nFree + nStr; i++) {
    const kind = pickKind(STRAND);
    const size = setup(i, kind, r.range(0.45, 0.78));
    leaves.push({ x: 0, z: 0, a: r() * Math.PI * 2, va: 0, size, kind, ph: r() * 10, vx: 0, vz: 0, stranded: true, placed: false, tilt: r.range(-0.12, 0.12), sink: r.range(0.0, 0.004) });
  }
  for (let i = nFree + nStr; i < count; i++) {
    const kind = pickKind(FINE);
    const size = setup(i, kind, r.range(0.6, 0.92));
    leaves.push({ x: 0, z: 0, a: r() * Math.PI * 2, va: 0, size, kind, ph: r() * 10, vx: 0, vz: 0, stranded: true, fine: true, placed: false, tilt: r.range(-0.06, 0.06), sink: r.range(0.0, 0.002) });
  }
  aCell.needsUpdate = true; aShape.needsUpdate = true; aCellPT.needsUpdate = true;
  mesh.instanceColor.needsUpdate = true;
  // r7 s3 parity 11-09: the load-time state of every leaf (pinned() re-simulates the free drifters from it)
  const leavesInit = leaves.map((L) => ({ ...L }));
  const POND = layout.POND, lily = layout.AQUATIC.waterLily;
  let strandTries = 0;
  function placeStranded() {
    const occ = ctx.rainOcc;
    if (!occ && strandTries++ < 600) return false;          // wait for the late-phase rain-occlusion map (~10 s max)
    const rs = ctx.rand(9191);
    const ok = (x, z) => field.depthAt(x, z) > 0.004 && signedDistPolygon(x, z, lotus) > 0.15 && signedDistPolygon(x, z, lily) > 0.1 &&
      (!occ || occ.heightAt(x, z) < waterY + 0.03);
    // wind at load: the prevailing drift pushes floating litter onto the downwind shores
    const W = ctx.env.uniforms.uWind.value, wl = Math.hypot(W.x, W.y) || 1, wx = W.x / wl, wz = W.y / wl;
    const shorePoint = () => {
      const k = rs.int(0, POND.length - 1), a = POND[k], b = POND[(k + 1) % POND.length];
      const tx = b[0] - a[0], tz = b[1] - a[1], tl = Math.hypot(tx, tz) || 1;
      let nx = -tz / tl, nz = tx / tl;                      // -> inward (into the water)
      let u = rs(), px = a[0] + tx * u, pz = a[1] + tz * u;
      if (!pointInPolygon(px + nx * 0.3, pz + nz * 0.3, POND)) { nx = -nx; nz = -nz; }
      // snap onto the REAL contact line (terrain waterline or a rock standing in the water), so drifts hug the stone
      const cAt = contactAt && contactAt();
      if (cAt) {
        for (let t = -0.6; t < 1.6; t += 0.02) { if (cAt(px + nx * t, pz + nz * t) >= 0) { px += nx * t; pz += nz * t; break; } }
      }
      return { px, pz, tx: tx / tl, tz: tz / tl, nx, nz };
    };
    let i = nFree;
    const end = nFree + nStr;
    for (let c = 0; c < 1500 && i < end; c++) {
      // a drift: a point just inside the outline, 1-4 leaves strung along the bank
      const s = shorePoint();
      // drifts collect where the water is deep right up to the edge (revetments, rock faces), less on beaches
      const edgeDepth = field.depthAt(s.px + s.nx * 0.15, s.pz + s.nz * 0.15);
      if (rs() > 0.3 + 0.7 * Math.min(1, Math.max(0, (edgeDepth - 0.1) / 0.35))) continue;
      const n = rs.int(1, 4), d0 = rs.range(0.03, 0.22);
      for (let j = 0; j < n && i < end; j++) {
        const along = (j - (n - 1) / 2) * rs.range(0.06, 0.13), off = d0 + rs.range(-0.03, 0.06);
        const x = s.px + s.tx * along + s.nx * off, z = s.pz + s.tz * along + s.nz * off;
        if (!ok(x, z)) continue;
        const L = leaves[i++]; L.x = x; L.z = z; L.placed = true;
      }
    }
    const placed = i - nFree;
    for (; i < end; i++) leaves[i].placed = false;          // (unused slots stay hidden)
    // fine debris: clusters hugging the downwind shores (a few cm from the bank, where the scum line is), some
    // strung along the leaf drifts, a sparse scatter of single bits on open water
    let f = end, fineN = 0;
    for (let c = 0; c < 4000 && f < count; c++) {
      const mode = rs();
      let x, z;
      if (mode < 0.72) {
        const s = shorePoint();
        const down = Math.max(0, -(s.nx * wx + s.nz * wz));  // shore facing the wind's travel (inward normal against the wind)
        if (rs() > 0.25 + 0.75 * down) continue;
        const n = rs.int(2, 7), d0 = rs.range(0.02, 0.14);
        for (let j = 0; j < n && f < count; j++) {
          const along = (rs() - 0.5) * 0.5, off = d0 + rs.range(-0.02, 0.08) + 0.04 * j * rs();
          x = s.px + s.tx * along + s.nx * off; z = s.pz + s.tz * along + s.nz * off;
          if (!ok(x, z)) continue;
          const L = leaves[f++]; L.x = x; L.z = z; L.placed = true; fineN++;
        }
        continue;
      } else if (mode < 0.9 && placed > 0) {
        const S = leaves[nFree + rs.int(0, placed - 1)];
        x = S.x + rs.range(-0.18, 0.18); z = S.z + rs.range(-0.18, 0.18);
      } else {
        x = rs.range(field.minX, field.maxX); z = rs.range(field.minZ, field.maxZ);
        if (field.depthAt(x, z) < 0.1) continue;
      }
      if (!ok(x, z)) continue;
      const L = leaves[f++]; L.x = x; L.z = z; L.placed = true; fineN++;
    }
    for (; f < count; f++) leaves[f].placed = false;
    if (ctx.isShot || ctx.params.has('waterstats')) console.log(`[water] stranded leaves: ${placed}/${nStr}, fine debris ${fineN}/${nFine} placed (occ ${!!occ}, tries ${strandTries}) wind ${wx.toFixed(2)},${wz.toFixed(2)}; free: ${leaves.slice(0, 12).map((L) => L.kind + '@' + L.x.toFixed(1) + ',' + L.z.toFixed(1)).join(' ')}`);
    return true;
  }
  let strandedReady = nStr + nFine === 0;

  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), s = new THREE.Vector3(), ps = new THREE.Vector3();
  let staticDone = false;
  // r7 s3 parity 11-09: matrix writes through a sink (live = the mesh exactly as before; pinned() = scratch)
  const liveSinkL = (i, m) => mesh.setMatrixAt(i, m);
  let sinkL = liveSinkL;
  function update(dt, t, wind, rippleSlopeAt) {
    dt = Math.min(dt, 0.05);
    if (!strandedReady) strandedReady = placeStranded();
    for (let i = 0; i < count; i++) {
      const L = leaves[i];
      if (L.stranded) {
        if (!strandedReady || !L.placed) { if (!staticDone) { m4.makeScale(0, 0, 0); sinkL(i, m4); } continue; }
        if (L.fine && staticDone) continue;                 // fine debris: placed once, static
        // caught against the bank: no drift, a faint bob, slightly waterlogged (sits a hair lower, tilted)
        e.set(L.tilt, L.a, L.tilt * 0.5, 'YXZ');
        q.setFromEuler(e);
        s.setScalar(L.size);
        ps.set(L.x, waterY + 0.002 - L.sink + (L.fine ? 0 : 0.001 * Math.sin(t * 1.1 + L.ph)), L.z);
        m4.compose(ps, q, s);
        sinkL(i, m4);
        continue;
      }
      // slow wind drift with gentle meander (cm/s), friction near the banks / in the lotus
      const wx = wind.x * wind.z * 0.03 + 0.008 * Math.sin(t * 0.05 + L.ph);
      const wz = wind.y * wind.z * 0.03 + 0.008 * Math.cos(t * 0.043 + L.ph * 1.3);
      const dep = field.depthAt(L.x, L.z);
      const inLotus = signedDistPolygon(L.x, L.z, lotus) < 0;
      const fr = dep < 0.08 ? 0.02 : inLotus ? 0.15 : 1;
      L.vx += (wx * fr - L.vx) * Math.min(1, dt * 0.3);
      L.vz += (wz * fr - L.vz) * Math.min(1, dt * 0.3);
      let nx = L.x + L.vx * dt, nz = L.z + L.vz * dt;
      if (field.depthAt(nx, nz) < 0.03) { nx = L.x; nz = L.z; L.vx *= -0.2; L.vz *= -0.2; }
      L.x = nx; L.z = nz;
      L.a += L.va * dt * fr;
      const sl = rippleSlopeAt ? rippleSlopeAt(L.x, L.z) : [0, 0];
      e.set(Math.atan(sl[1]) * 0.6, L.a, -Math.atan(sl[0]) * 0.6, 'YXZ');
      q.setFromEuler(e);
      s.setScalar(L.size);
      ps.set(L.x, waterY + 0.004 + 0.002 * Math.sin(t * 1.3 + L.ph), L.z);
      m4.compose(ps, q, s);
      sinkL(i, m4);
    }
    if (strandedReady && !staticDone && nStr + nFine > 0) staticDone = true;
    if (sinkL === liveSinkL) mesh.instanceMatrix.needsUpdate = true;
  }
  update(0.016, 0, { x: 1, y: 0, z: 0 });
  // r7 s3 parity 11-09 PT-facing (photomode session ?pmpondpin=1): the leaf matrices at time T as a DETERMINISTIC function of T - free
  // drifters re-simulated at a fixed dt from their load-time state with the current (time-independent) wind direction / strength, no
  // ripple tilt; stranded leaves / fine debris as placed (static once placed). No live side effect.
  function pinned(T, dt = 1 / 30) {
    const keep = { leaves, sinkL, staticDone, strandedReady }, M = new Float32Array(count * 16), t0 = performance.now();
    let n = 0;
    try {
      leaves = keep.leaves.map((L, i) => (L.stranded ? { ...L } : { ...leavesInit[i] }));
      sinkL = (i, m) => m.toArray(M, i * 16); staticDone = false;
      update(0.016, 0, { x: 1, y: 0, z: 0 });
      const W = ctx.env.uniforms.uWind.value, w = { x: W.x, y: W.y, z: W.z };
      n = Math.max(0, Math.round(T / dt));
      for (let k = 1; k <= n; k++) update(dt, k * dt, w);
    } finally { leaves = keep.leaves; sinkL = keep.sinkL; staticDone = keep.staticDone; strandedReady = keep.strandedReady; }
    return { matrices: M, T, steps: n, ms: Math.round(performance.now() - t0) };
  }
  mesh.userData.leavesPinned = pinned;
  return { mesh, update, items: leaves, pinned };
}
