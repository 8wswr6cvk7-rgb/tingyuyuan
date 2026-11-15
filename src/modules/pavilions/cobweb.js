// r4 de-perfection: dusty corner cobwebs high up under the roofs (lived-in, not ruined: a few per structure).
// One merged mesh, one transparent material (alpha = a canvas web texture in polar UVs: u across the corner from
// arm 1 to arm 2, v from the corner to the free edge). Each web is a slightly billowed fan between two members.
import * as THREE from 'three';

function hashR(seed) { let s = seed >>> 0 || 1; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }

/** polar web alpha texture (u across the corner from arm 1 to arm 2, v from the corner to the free edge).
 *  r5 arch#4: an old web is a few sagging CATENARY strands strung between the two members plus three or four anchor
 *  threads, thin and soft, fading toward the free edge - not the r4 dense tangle of short straight white lines. */
export function cobwebTexture(seed = 7) {
  const S = 1024, cv = document.createElement('canvas');
  cv.width = cv.height = S;
  const g = cv.getContext('2d');
  g.fillStyle = '#000'; g.fillRect(0, 0, S, S);
  const r = hashR(seed);
  const X = (u) => u * S, Y = (v) => (1 - v) * S;          // canvas y down: v = 0 (corner) at the bottom row
  g.lineCap = 'round';
  // catenary through (u0,v0)-(u1,v1) sagging by `sag` (in v, outward = away from the corner, i.e. downhill)
  const cat = (u0, v0, u1, v1, sag, w, a) => {
    g.strokeStyle = `rgba(255,255,255,${a})`; g.lineWidth = w;
    g.beginPath();
    for (let i = 0; i <= 24; i++) {
      const t = i / 24, c = (Math.cosh((t - 0.5) * 2.4) - Math.cosh(1.2)) / (1 - Math.cosh(1.2));   // 0 at ends, 1 mid
      const u = u0 + (u1 - u0) * t, v = v0 + (v1 - v0) * t + sag * c;
      if (i) g.lineTo(X(u), Y(v)); else g.moveTo(X(u), Y(v));
    }
    g.stroke();
  };
  // anchor threads from the corner along / between the members (slightly slack)
  const anchors = [0.02, 0.98, 0.3 + 0.15 * r(), 0.62 + 0.15 * r()];
  for (const u of anchors) { const e = u < 0.05 || u > 0.95; cat(u, 0.0, u + (r() - 0.5) * 0.08, 0.7 + 0.2 * r(), 0.02 + 0.03 * r(), e ? 1.8 : 1.2, e ? 0.42 : 0.3); }
  // catenary strands strung across the corner, denser near it, sagging outward
  for (let k = 0; k < 15; k++) {
    const v = 0.06 + Math.pow(k / 14, 1.25) * 0.72 + (r() - 0.5) * 0.03;
    const u0 = 0.01 + r() * 0.05, u1 = 0.94 + r() * 0.05;
    cat(u0, v + (r() - 0.5) * 0.04, u1, v + (r() - 0.5) * 0.04, 0.03 + 0.07 * v + 0.03 * r(), 0.9 + r() * 0.6, (0.22 + 0.22 * r()) * (1 - 0.55 * v));
  }
  // two broken strands hanging loose from one member
  for (let k = 0; k < 2; k++) { const u0 = k ? 0.97 : 0.03, v0 = 0.35 + 0.3 * r(); cat(u0, v0, u0 + (k ? -0.3 : 0.3), v0 + 0.18, 0.08, 1.0, 0.22); }
  // a little dust caught where strands cross the anchors, and a faint haze in the corner
  for (let k = 0; k < 18; k++) {
    const u = anchors[k % anchors.length] + (r() - 0.5) * 0.03, v = Math.pow(r(), 1.6) * 0.6, rad = 2 + r() * 4;
    const gr = g.createRadialGradient(X(u), Y(v), 0, X(u), Y(v), rad * 2);
    gr.addColorStop(0, `rgba(255,255,255,${0.12 + r() * 0.15})`); gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr; g.beginPath(); g.arc(X(u), Y(v), rad * 2, 0, Math.PI * 2); g.fill();
  }
  const haze = g.createLinearGradient(0, Y(0), 0, Y(0.25));
  haze.addColorStop(0, 'rgba(255,255,255,0.12)'); haze.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = haze; g.fillRect(0, Y(0.25), S, S * 0.25);
  // soft falloff toward the free edge
  g.globalCompositeOperation = 'multiply';            // (the alpha map reads G: scale the colour, not the canvas alpha)
  const fade = g.createLinearGradient(0, Y(0), 0, Y(1));
  fade.addColorStop(0, '#fff'); fade.addColorStop(0.55, '#d9d9d9'); fade.addColorStop(1, '#000');
  g.fillStyle = fade; g.fillRect(0, 0, S, S);
  g.globalCompositeOperation = 'source-over';
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.NoColorSpace;
  t.anisotropy = 8;
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
}

/** collects web fans; mesh() merges them */
export class Webs {
  constructor() { this.P = []; this.N = []; this.U = []; this.I = []; this.n = 0; }
  /**
   * C corner (world), e1 / e2 unit arm directions along the two members, L1 / L2 arm lengths (m), billow (m, along the
   * plane normal sign chosen by `down` = prefer the web sagging downward), seed.
   */
  add(C, e1, e2, L1, L2, o = {}) {
    const na = 10, nr = 6;
    const nx = e1[1] * e2[2] - e1[2] * e2[1], ny = e1[2] * e2[0] - e1[0] * e2[2], nz = e1[0] * e2[1] - e1[1] * e2[0];
    let nl = Math.hypot(nx, ny, nz) || 1, n = [nx / nl, ny / nl, nz / nl];
    if (n[1] > 0) n = n.map((x) => -x);                                    // billow sags downward
    const bil = o.billow ?? 0.03, inset = o.inset ?? 0.3, base = this.n;
    for (let i = 0; i <= na; i++) {
      const a = i / na;
      let d = [e1[0] * (1 - a) + e2[0] * a, e1[1] * (1 - a) + e2[1] * a, e1[2] * (1 - a) + e2[2] * a];
      const dl = Math.hypot(d[0], d[1], d[2]) || 1; d = d.map((x) => x / dl);
      const L = (L1 * (1 - a) + L2 * a) * (1 - inset * 4 * a * (1 - a));  // concave free edge
      for (let j = 0; j <= nr; j++) {
        const v = j / nr, rr = v * L;
        const b = bil * Math.sin(Math.PI * a) * 4 * v * (1 - v * 0.55);
        this.P.push(C[0] + d[0] * rr + n[0] * b, C[1] + d[1] * rr + n[1] * b, C[2] + d[2] * rr + n[2] * b);
        this.N.push(n[0], n[1], n[2]);
        this.U.push(a, v);
        this.n++;
      }
    }
    for (let i = 0; i < na; i++) for (let j = 0; j < nr; j++) {
      const k = base + i * (nr + 1) + j;
      this.I.push(k, k + nr + 1, k + 1, k + 1, k + nr + 1, k + nr + 2);
    }
  }
  mesh(material) {
    if (!this.n) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.P, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.N, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.U, 2));
    g.setIndex(this.I);
    g.computeBoundingSphere();
    const m = new THREE.Mesh(g, material);
    m.name = 'pav-cobwebs';
    m.renderOrder = 2;
    return m;
  }
}

export function cobwebMaterial() {
  const m = new THREE.MeshStandardMaterial({
    color: 0x8c8880, roughness: 0.9, metalness: 0, alphaMap: cobwebTexture(7), transparent: true, opacity: 0.5,   // r5: dusty grey, fainter
    depthWrite: false, side: THREE.DoubleSide,
  });
  m.name = 'pav_cobweb_gauze';          // gi: translucent sheet (name /gauze/), no deep-interior assist
  m.userData.translucency = 0.6;
  return m;
}
