// Canvas textures private to the pavilions module: 望砖 (roof underside bricks, whitewashed),
// carved/painted plaques (匾额) with calligraphy, lantern silk.
import * as THREE from 'three';

const FONT = '"STKaiti","KaiTi","华文楷体","楷体","SimSun","Songti SC",serif';

function rngf(seed) { let a = seed >>> 0; return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function canvas(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }
function tex(c, srgb = true, repeat = true) {
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8; t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; t.needsUpdate = true;
  return t;
}

/** 望砖 (r5 detail#8): thin fired-clay bricks ~0.24 x 0.096 m laid across the rafters in running COURSES up the slope.
 *  Grey-buff clay with a tone per brick (some greyer, some buff, a few over-fired dark), firing mottle, pits, thin lime
 *  course joints; the end joints fall on the rafters (u multiples of 0.24 = rafter pitch) and are faint. Covers
 *  1.92 m x 1.92 m (8 bricks x 20 courses) so the repeat does not read as a grid. Leak stains / soot come from the
 *  module's vertex colours (weatherColors 'wz'). */
export function wangZhuanTexture() {
  const S = 2048, c = canvas(S, S), g = c.getContext('2d', { willReadFrequently: true }), r = rngf(91);
  const M = 1.92, px = S / M;
  const bw = 0.24 * px, bh = 0.096 * px;
  g.fillStyle = 'rgb(176,170,156)'; g.fillRect(0, 0, S, S);              // lime bed showing in the joints
  for (let j = 0; j < 20; j++) for (let i = 0; i < 8; i++) {
    const t = 0.86 + r() * 0.2, buff = r(), over = r() < 0.06 ? 0.72 : 1;
    const cr = (150 + 14 * buff) * t * over, cg = (144 + 6 * buff) * t * over, cb = (134 - 8 * buff) * t * over;
    const x0 = i * bw, y0 = j * bh, jw = 2 + r() * 1.5;                  // lime course joint 2-3.5 mm
    g.fillStyle = `rgb(${cr | 0},${cg | 0},${cb | 0})`;
    g.fillRect(x0 + 0.6, y0 + jw * 0.5, bw - 1.2, bh - jw);
    // firing mottle and a slightly darker skin toward the brick ends (they sit on the smoky rafters)
    for (let k = 0; k < 14; k++) {
      const x = x0 + r() * bw, y = y0 + r() * bh, rad = 8 + r() * 40;
      const gr = g.createRadialGradient(x, y, 0, x, y, rad);
      gr.addColorStop(0, r() < 0.5 ? 'rgba(90,82,70,0.07)' : 'rgba(205,196,178,0.06)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = gr; g.fillRect(Math.max(x0, x - rad), Math.max(y0, y - rad), Math.min(2 * rad, bw), Math.min(2 * rad, bh));
    }
    for (const ex of [x0, x0 + bw - 18]) { const gr = g.createLinearGradient(ex, 0, ex + 18, 0); gr.addColorStop(ex === x0 ? 0 : 1, 'rgba(60,54,46,0.12)'); gr.addColorStop(ex === x0 ? 1 : 0, 'rgba(60,54,46,0)'); g.fillStyle = gr; g.fillRect(ex, y0, 18, bh); }
    for (let k = 0; k < 6; k++) { g.fillStyle = `rgba(70,64,56,${0.15 + r() * 0.2})`; const x = x0 + r() * bw, y = y0 + r() * bh; g.beginPath(); g.arc(x, y, 0.8 + r() * 1.8, 0, Math.PI * 2); g.fill(); }
    // occasional lime smear from the bedding squeezed through a joint
    if (r() < 0.25) { g.fillStyle = 'rgba(205,200,186,0.35)'; g.fillRect(x0 + r() * bw * 0.6, y0 + (r() < 0.5 ? 0 : bh - 6), 20 + r() * 60, 3 + r() * 4); }
  }
  // end joints (on the rafters): faint, slightly irregular
  g.strokeStyle = 'rgba(120,112,100,0.45)';
  for (let i = 0; i <= 8; i++) for (let j = 0; j < 20; j++) { g.lineWidth = 1 + r(); const x = i * bw + (r() - 0.5) * 2; g.beginPath(); g.moveTo(x, j * bh); g.lineTo(x, (j + 1) * bh); g.stroke(); }
  // fine grain noise
  const id = g.getImageData(0, 0, S, S), d = id.data;
  for (let i = 0; i < d.length; i += 4) { const n = (r() - 0.5) * 10; d[i] += n; d[i + 1] += n; d[i + 2] += n * 0.9; }
  g.putImageData(id, 0, 0);
  const t = tex(c); t.repeat.set(1 / M, 1 / M);
  return t;
}

/**
 * Plaque 匾额 with incised, painted calligraphy (right-to-left).
 * o: { text, sub (落款, vertical), w, h (metres), ground, ink }
 */
export function plaqueTextures(o) {
  const W = 1024, H = Math.round(W * o.h / o.w);
  const c = canvas(W, H), g = c.getContext('2d', { willReadFrequently: true }), r = rngf(o.seed || 7);
  // weathered lacquer ground with wood grain showing through
  g.fillStyle = o.ground || '#2e2119'; g.fillRect(0, 0, W, H);
  for (let i = 0; i < 260; i++) {
    const y = r() * H, a = 0.03 + r() * 0.05;
    g.strokeStyle = r() < 0.5 ? `rgba(90,62,40,${a})` : `rgba(10,6,4,${a})`;
    g.lineWidth = 1 + r() * 2.5;
    g.beginPath(); g.moveTo(0, y);
    for (let x = 0; x <= W; x += 64) g.lineTo(x, y + Math.sin(x * 0.004 + i) * 6 + (r() - 0.5) * 2);
    g.stroke();
  }
  // lacquer crackle & wear
  for (let i = 0; i < 90; i++) {
    g.strokeStyle = `rgba(120,90,60,${0.05 + r() * 0.08})`; g.lineWidth = 0.8;
    let x = r() * W, y = r() * H; g.beginPath(); g.moveTo(x, y);
    for (let k = 0; k < 5; k++) { x += (r() - 0.5) * 40; y += (r() - 0.5) * 14; g.lineTo(x, y); }
    g.stroke();
  }
  // inner border line
  g.strokeStyle = 'rgba(150,120,70,0.35)'; g.lineWidth = 3; g.strokeRect(22, 22, W - 44, H - 44);
  // calligraphy (right to left)
  const chars = [...o.text].reverse();
  const n = chars.length;
  const cell = (W - 220) / n;
  const fs = Math.min(cell * 0.92, H * 0.74);
  const mask = canvas(W, H), mg = mask.getContext('2d', { willReadFrequently: true });
  mg.fillStyle = '#000'; mg.fillRect(0, 0, W, H);
  const rots = chars.map(() => (r() - 0.5) * 0.03), jy = chars.map(() => (r() - 0.5) * H * 0.02);
  const drawText = (ctx2, color, dx = 0, dy = 0) => {
    ctx2.fillStyle = color; ctx2.textAlign = 'center'; ctx2.textBaseline = 'middle';
    ctx2.font = `bold ${fs}px ${FONT}`;
    chars.forEach((ch, i) => {
      const x = 140 + cell * (i + 0.5) + dx, y = H * 0.52 + dy + jy[i];
      ctx2.save(); ctx2.translate(x, y); ctx2.rotate(rots[i]); ctx2.fillText(ch, 0, 0); ctx2.restore();
    });
  };
  // incised shadow edge, then paint — brush texture: the paint layer gets dry-brush (飞白) streaks along the
  // stroke direction and ink-density jitter so the characters read as written, not typeset
  drawText(g, 'rgba(0,0,0,0.65)', 3, 4);
  const ink = canvas(W, H), ig = ink.getContext('2d', { willReadFrequently: true });
  drawText(ig, o.ink || '#6d8a62');
  ig.globalCompositeOperation = 'destination-out';
  for (let i = 0; i < 900; i++) {
    const x = r() * W, y = r() * H, L = 20 + r() * 90, ang = -0.35 + (r() - 0.5) * 0.5 + (r() < 0.4 ? Math.PI / 2 : 0);
    ig.strokeStyle = `rgba(0,0,0,${0.08 + r() * 0.3})`; ig.lineWidth = 0.6 + r() * 1.8;
    ig.beginPath(); ig.moveTo(x, y); ig.lineTo(x + Math.cos(ang) * L, y + Math.sin(ang) * L); ig.stroke();
  }
  ig.globalCompositeOperation = 'source-atop';
  for (let i = 0; i < 60; i++) {
    const x = r() * W, y = r() * H, rad = 20 + r() * 70;
    const gr = ig.createRadialGradient(x, y, 0, x, y, rad);
    gr.addColorStop(0, r() < 0.5 ? 'rgba(20,30,18,0.22)' : 'rgba(160,190,150,0.16)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
    ig.fillStyle = gr; ig.fillRect(x - rad, y - rad, rad * 2, rad * 2);
  }
  g.drawImage(ink, 0, 0);
  drawText(mg, '#fff');
  // 落款 small vertical text at left + seal
  if (o.sub) {
    const sf = H * 0.085;
    g.font = `${sf}px ${FONT}`; g.fillStyle = o.ink || '#6d8a62'; g.textAlign = 'center'; g.textBaseline = 'top';
    mg.font = `${sf}px ${FONT}`; mg.fillStyle = '#fff'; mg.textAlign = 'center'; mg.textBaseline = 'top';
    [...o.sub].forEach((ch, i) => { g.fillText(ch, 78, H * 0.16 + i * sf * 1.05); mg.fillText(ch, 78, H * 0.16 + i * sf * 1.05); });
    const sy = H * 0.16 + o.sub.length * sf * 1.05 + 8;
    g.fillStyle = '#8e2a1c'; g.fillRect(62, sy, sf * 1.1, sf * 1.1);
    g.fillStyle = 'rgba(230,200,170,0.85)'; g.font = `${sf * 0.48}px ${FONT}`;
    // seal 聽雨園印 (traditional characters, read right column first)
    g.fillText('聽', 62 + sf * 0.8, sy + sf * 0.05); g.fillText('雨', 62 + sf * 0.8, sy + sf * 0.55);
    g.fillText('園', 62 + sf * 0.3, sy + sf * 0.05); g.fillText('印', 62 + sf * 0.3, sy + sf * 0.55);
  }
  // paint wear: speckles removing paint
  const id = g.getImageData(0, 0, W, H), d = id.data;
  for (let i = 0; i < d.length; i += 4) { const nn = (r() - 0.5) * 10; d[i] += nn; d[i + 1] += nn; d[i + 2] += nn; }
  g.putImageData(id, 0, 0);
  // bump: incised characters (dark = low)
  const bump = canvas(W, H), bg = bump.getContext('2d', { willReadFrequently: true });
  bg.fillStyle = '#fff'; bg.fillRect(0, 0, W, H);
  bg.filter = 'blur(1.5px)';
  drawText(bg, '#000');
  bg.filter = 'none';
  bg.strokeStyle = '#888'; bg.lineWidth = 3; bg.strokeRect(22, 22, W - 44, H - 44);
  const map = tex(c, true, false), bmp = tex(bump, false, false);
  return { map, bump: bmp };
}

/** silk for lanterns: ivory with fibre, darker aged rims, faint painted orchid on alternate panels */
export function silkTexture(seed = 3) {
  const W = 256, H = 256, c = canvas(W, H), g = c.getContext('2d', { willReadFrequently: true }), r = rngf(seed);
  g.fillStyle = '#efe0bf'; g.fillRect(0, 0, W, H);
  for (let i = 0; i < 400; i++) { g.fillStyle = `rgba(${r() < 0.5 ? '255,245,220' : '170,140,100'},${0.04 + r() * 0.05})`; g.fillRect(0, r() * H, W, 1); }
  for (let i = 0; i < 200; i++) { g.fillStyle = `rgba(150,120,80,${0.03 + r() * 0.04})`; g.fillRect(r() * W, 0, 1, H); }
  const rim = g.createLinearGradient(0, 0, 0, H);
  rim.addColorStop(0, 'rgba(120,80,40,0.35)'); rim.addColorStop(0.12, 'rgba(0,0,0,0)'); rim.addColorStop(0.88, 'rgba(0,0,0,0)'); rim.addColorStop(1, 'rgba(120,80,40,0.35)');
  g.fillStyle = rim; g.fillRect(0, 0, W, H);
  // faint ink orchid leaves
  g.strokeStyle = 'rgba(60,50,40,0.30)'; g.lineCap = 'round';
  for (let k = 0; k < 5; k++) {
    g.lineWidth = 1.5 + r() * 2.5; g.beginPath();
    const x0 = W * 0.35 + r() * W * 0.3, y0 = H * 0.86;
    g.moveTo(x0, y0); g.quadraticCurveTo(x0 + (r() - 0.5) * 120, H * 0.45, x0 + (r() - 0.5) * 160, H * (0.25 + r() * 0.2)); g.stroke();
  }
  return tex(c, true, false);
}

/** emissive map for lantern silk: the candle core glows (soft vertical + lateral falloff to the ribs and rims),
 *  painted orchids and fibres modulate it. UV: u across a panel 0..1, v bottom 0 .. top 1. */
export function silkGlowTexture(seed = 5) {
  const W = 256, H = 256, c = canvas(W, H), g = c.getContext('2d', { willReadFrequently: true }), r = rngf(seed);
  g.fillStyle = '#000'; g.fillRect(0, 0, W, H);
  // core: elongated soft ellipse slightly below the middle (flame height)
  const id = g.getImageData(0, 0, W, H), d = id.data;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const u = x / (W - 1), v = 1 - y / (H - 1);
    const du = (u - 0.5) / 0.42, dv = (v - 0.44) / 0.5;
    const core = Math.exp(-(du * du + dv * dv) * 1.6);
    const rim = Math.min(1, Math.min(v, 1 - v) / 0.1) * Math.min(1, Math.min(u, 1 - u) / 0.06);
    const k = (0.1 + 0.9 * core) * rim;
    const i = (y * W + x) * 4;
    d[i] = 255 * k; d[i + 1] = 236 * k; d[i + 2] = 200 * k; d[i + 3] = 255;
  }
  g.putImageData(id, 0, 0);
  for (let i = 0; i < 300; i++) { g.fillStyle = `rgba(0,0,0,${0.04 + r() * 0.06})`; g.fillRect(0, r() * H, W, 1); }
  g.strokeStyle = 'rgba(0,0,0,0.45)'; g.lineCap = 'round';
  for (let k = 0; k < 5; k++) {
    g.lineWidth = 1.5 + r() * 2.5; g.beginPath();
    const x0 = W * 0.35 + r() * W * 0.3, y0 = H * 0.86;
    g.moveTo(x0, y0); g.quadraticCurveTo(x0 + (r() - 0.5) * 120, H * 0.45, x0 + (r() - 0.5) * 160, H * (0.25 + r() * 0.2)); g.stroke();
  }
  return tex(c, true, false);
}

/** velvety cushion moss: deep / yellow-green speckle with dark crevices (tiles every 0.25 m) */
export function mossTexture(seed = 17) {
  const S = 256, c = canvas(S, S), g = c.getContext('2d', { willReadFrequently: true }), r = rngf(seed);
  g.fillStyle = '#4a5a24'; g.fillRect(0, 0, S, S);
  for (let i = 0; i < 2600; i++) {
    const x = r() * S, y = r() * S, rad = 1 + r() * 3.5;
    const t = r();
    g.fillStyle = t < 0.3 ? `rgba(28,36,14,${0.5 + r() * 0.4})` : t < 0.8 ? `rgba(${92 + r() * 40},${118 + r() * 30},${40 + r() * 20},${0.4 + r() * 0.4})` : `rgba(150,160,70,${0.3 + r() * 0.3})`;
    g.beginPath(); g.arc(x, y, rad, 0, Math.PI * 2); g.fill();
    for (const [dx, dy] of [[S, 0], [-S, 0], [0, S], [0, -S]]) if (x + dx > -rad && x + dx < S + rad && y + dy > -rad && y + dy < S + rad) { g.beginPath(); g.arc(x + dx, y + dy, rad, 0, Math.PI * 2); g.fill(); }
  }
  const t = tex(c); t.repeat.set(4, 4);
  return t;
}
/** emissive map for window paper lit from inside: soft cloudy formation, brighter in the middle of a panel */
export function paperGlowTexture(seed = 9) {
  const S = 256, c = canvas(S, S), g = c.getContext('2d', { willReadFrequently: true }), r = rngf(seed);
  const gr = g.createRadialGradient(S / 2, S * 0.55, S * 0.05, S / 2, S * 0.5, S * 0.75);
  gr.addColorStop(0, '#fff6e6'); gr.addColorStop(1, '#8a7a66');
  g.fillStyle = gr; g.fillRect(0, 0, S, S);
  for (let i = 0; i < 160; i++) { const x = r() * S, y = r() * S, rad = 10 + r() * 40; const q = g.createRadialGradient(x, y, 0, x, y, rad); q.addColorStop(0, `rgba(${r() < 0.5 ? '255,250,240' : '120,100,80'},0.12)`); q.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = q; g.fillRect(x - rad, y - rad, rad * 2, rad * 2); }
  return tex(c, true, false);
}
