// Canvas-painted textures for interior_rooms (no external assets).
// Everything is deterministic (seeded) so screenshots are stable.
import * as THREE from 'three';
import { rng } from '../../core/util.js';

const KAI = '"STKaiti","KaiTi","Kaiti SC","楷体",serif';
// STXingkai / STLiti have no traditional glyphs (the browser silently substitutes another face per missing character),
// so all writing uses STKaiti / KaiTi, which cover 繁體 fully.
const XING = '"STKaiti","KaiTi","Kaiti TC",serif';
const LI = '"LiSu","STLiti","SimSun",serif';

export function canvas(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }
export function toTex(c, o = {}) {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = o.srgb === false ? THREE.NoColorSpace : THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = o.clamp ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
  t.anisotropy = o.aniso ?? 8;
  if (o.repeat) t.repeat.set(o.repeat[0], o.repeat[1]);
  t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return t;
}

// ----------------------------------------------------------------------------- noise helpers
/** Small value-noise canvas (grey) used as a stamp for mottling. */
function noiseStamp(size, cells, seed, contrast = 1) {
  const r = rng(seed); const c = canvas(size, size); const g = c.getContext('2d', { willReadFrequently: true });
  const img = g.createImageData(size, size);
  const grid = []; for (let i = 0; i < cells * cells; i++) grid.push(r());
  const at = (x, y) => grid[((y % cells + cells) % cells) * cells + ((x % cells + cells) % cells)];
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const fx = x / size * cells, fy = y / size * cells, x0 = Math.floor(fx), y0 = Math.floor(fy);
    let tx = fx - x0, ty = fy - y0; tx = tx * tx * (3 - 2 * tx); ty = ty * ty * (3 - 2 * ty);
    let v = (at(x0, y0) * (1 - tx) + at(x0 + 1, y0) * tx) * (1 - ty) + (at(x0, y0 + 1) * (1 - tx) + at(x0 + 1, y0 + 1) * tx) * ty;
    v = Math.min(1, Math.max(0, 0.5 + (v - 0.5) * contrast));
    const i = (y * size + x) * 4; img.data[i] = img.data[i + 1] = img.data[i + 2] = v * 255; img.data[i + 3] = 255;
  }
  g.putImageData(img, 0, 0); return c;
}
/** Overlay soft mottling (multi-octave) onto g within w x h. amt ~0.05..0.2 */
function mottle(g, w, h, seed, amt = 0.1, cellsList = [4, 9, 23]) {
  g.save();
  cellsList.forEach((cells, k) => {
    const s = noiseStamp(128, cells, seed + k * 31, 1.4);
    g.globalAlpha = amt / (k + 1) * 1.2;
    g.globalCompositeOperation = 'overlay';
    g.drawImage(s, 0, 0, w, h);
  });
  g.restore();
}
/** Fine fibres (paper / silk slubs). */
function fibres(g, w, h, seed, n, col, len = 18, alpha = 0.08) {
  const r = rng(seed); g.save(); g.strokeStyle = col; g.lineWidth = 0.6;
  for (let i = 0; i < n; i++) {
    const x = r() * w, y = r() * h, a = r() * Math.PI * 2, l = len * (0.3 + r());
    g.globalAlpha = alpha * (0.3 + r());
    g.beginPath(); g.moveTo(x, y);
    g.quadraticCurveTo(x + Math.cos(a + 0.6) * l * 0.5, y + Math.sin(a + 0.6) * l * 0.5, x + Math.cos(a) * l, y + Math.sin(a) * l);
    g.stroke();
  }
  g.restore();
}
function speckle(g, w, h, seed, n, col, rmax = 1.2, alpha = 0.3) {
  const r = rng(seed); g.save(); g.fillStyle = col;
  for (let i = 0; i < n; i++) { g.globalAlpha = alpha * r(); g.beginPath(); g.arc(r() * w, r() * h, 0.3 + r() * rmax, 0, Math.PI * 2); g.fill(); }
  g.restore();
}

// ----------------------------------------------------------------------------- ink writing
// Brush-written characters (not typeset): the Kai glyph is only the skeleton. It is tilted / skewed / resized by
// hand, blurred and re-thresholded with a noise-varying level (strokes swell where the brush is pressed and thin
// where it lifts, stroke ends round off like a brush tip), displaced by a smooth wander + fibre-rough edge field,
// mottled in density, streaked with dry-brush 飛白 where the brush runs out of ink, darker where ink pools at the
// stroke edges, and bled into the absorbent xuan paper (wet ink spreads more). `ink` (0.35..1) is the brush load.
const _vnP = new Uint8Array(512);
{ const r = rng(977); const p = [...Array(256).keys()]; for (let i = 255; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [p[i], p[j]] = [p[j], p[i]]; } for (let i = 0; i < 512; i++) _vnP[i] = p[i & 255]; }
function vn2(x, y) {   // smooth value noise 0..1
  const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi;
  const X = xi & 255, Y = yi & 255;
  const h = (i, j) => _vnP[_vnP[(X + i) & 255] + ((Y + j) & 255)] / 255;
  const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
  return (h(0, 0) * (1 - u) + h(1, 0) * u) * (1 - v) + (h(0, 1) * (1 - u) + h(1, 1) * u) * v;
}
const sst = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const _bc = { c: null, h: null };
function inkChar(g, ch, x, y, size, ink, r, font = XING, o = null) {
  const px = size, pad = Math.ceil(px * 0.24), S = Math.ceil(px + 2 * pad);
  if (!_bc.c || _bc.c.width < S) { _bc.c = canvas(S, S); _bc.h = canvas(S, S); }
  const c = _bc.c, q = c.getContext('2d', { willReadFrequently: true });
  q.setTransform(1, 0, 0, 1, 0, 0); q.clearRect(0, 0, c.width, c.height);
  q.textAlign = 'center'; q.textBaseline = 'middle'; q.font = `${px}px ${font}`;
  q.translate(S / 2 + (r() - 0.5) * px * 0.03, S / 2 + px * 0.03 + (r() - 0.5) * px * 0.04);
  q.rotate((r() - 0.5) * 0.1);                                   // +-3 deg
  q.transform(1, 0, (r() - 0.5) * 0.14 - 0.03, 1, 0, 0);          // hand slant (行楷 lean)
  // r5: o.hand = one writer's hand in a narrow band (the main poem sheet): per-character shape scale within +-4 %
  // and stroke weight within +-10 % (fresh ink a little heavier, the end of a load a little lighter); without it the
  // wide practice-sheet variation (emphatic characters, pressed strokes) is kept
  if (o && o.hand) q.scale(0.98 + r() * 0.06, 0.98 + r() * 0.05); else q.scale(0.93 + r() * 0.15, 0.94 + r() * 0.12);
  const wet = Math.min(1, Math.max(0, (ink - 0.35) / 0.65));    // 1 = just dipped
  q.filter = `blur(${Math.max(0.6, px * (0.014 + 0.008 * wet)).toFixed(2)}px)`;
  q.fillStyle = '#fff'; q.strokeStyle = '#fff'; q.lineJoin = 'round'; q.lineCap = 'round';
  // r3: a loaded brush lays a much heavier line than the Kai outline: thicken by a stroked outline whose width
  // varies per character (fresh ink and emphatic characters heavy, the end of a load lighter)
  if (o && o.hand) q.lineWidth = px * o.hand * (1 + 0.05 * (wet - 0.6) / 0.4 + 0.05 * (2 * r() - 1));
  else q.lineWidth = px * (0.016 + 0.02 * wet + 0.016 * r());
  q.strokeText(ch, 0, 0); q.fillText(ch, 0, 0);
  if (!(o && o.hand) && r() < 0.35) q.fillText(ch, px * 0.008, px * 0.005);        // pressed, fattened strokes
  q.setTransform(1, 0, 0, 1, 0, 0); q.filter = 'none';
  const src = q.getImageData(0, 0, S, S).data;
  const A = new Float32Array(S * S); for (let i = 0; i < S * S; i++) A[i] = src[i * 4 + 3] / 255;
  const out = q.createImageData(S, S), od = out.data;
  const ox = r() * 90, oy = r() * 90;
  const wob = px * 0.012, edge = px * 0.005, reach = Math.ceil(wob + edge + 1);
  const f1 = 2.4 / px, f2 = 24 / px, f3 = 7 / px;
  // dry-brush zones: more and stronger as the brush empties; streaks follow the stroke direction
  const nz = wet > 0.75 ? 0 : wet > 0.4 ? 1 : 2 + (o && o.hand ? 1 : 0), dry = [];
  for (let k = 0; k < nz; k++) {
    const a = (r() < 0.55 ? 0 : Math.PI / 2) + (r() - 0.5) * 0.6;
    dry.push({ x: S * (0.25 + 0.5 * r()), y: S * (0.25 + 0.5 * r()), R: px * (0.14 + 0.14 * r()), c: Math.cos(a), s: Math.sin(a), k: 0.4 + 0.35 * (1 - wet) });
  }
  // r5: one hand -> the ink density carries the rhythm instead (dense after a dip, greyer and drier toward the end of a load)
  const dens0 = o && o.hand ? 0.72 + 0.28 * wet : 0.86 + 0.14 * wet, alpha = 0.9 + 0.08 * wet;
  const samp = (sx, sy) => {
    if (sx < 0 || sy < 0 || sx >= S - 1 || sy >= S - 1) return 0;
    const xi = sx | 0, yi = sy | 0, fx = sx - xi, fy = sy - yi, k = yi * S + xi;
    return (A[k] * (1 - fx) + A[k + 1] * fx) * (1 - fy) + (A[k + S] * (1 - fx) + A[k + S + 1] * fx) * fy;
  };
  for (let yy = 1; yy < S - 1; yy++) for (let xx = 1; xx < S - 1; xx++) {
    if (A[yy * S + xx] < 0.004 && samp(xx - reach, yy) < 0.004 && samp(xx + reach, yy) < 0.004 && samp(xx, yy - reach) < 0.004 && samp(xx, yy + reach) < 0.004) continue;
    const dx = (vn2(xx * f1 + ox, yy * f1) - 0.5) * 2 * wob + (vn2(xx * f2 + 7, yy * f2 + oy) - 0.5) * 2 * edge;
    const dy = (vn2(xx * f1 + 13, yy * f1 + oy) - 0.5) * 2 * wob + (vn2(xx * f2 + oy, yy * f2 + 3) - 0.5) * 2 * edge;
    const a = samp(xx + dx, yy + dy);
    if (a < 0.03) continue;
    const th = 0.4 + (vn2(xx * f1 * 0.8 + 31, yy * f1 * 0.8 + 17) - 0.5) * 0.3;   // pressure: swell / thin
    let m = sst(th - 0.1, th + 0.1, a);
    if (m <= 0.002) continue;
    for (const d of dry) {
      const e = Math.exp(-((xx - d.x) ** 2 + (yy - d.y) ** 2) / (d.R * d.R));
      if (e < 0.02) continue;
      const u = xx * d.c + yy * d.s, v = -xx * d.s + yy * d.c;
      m *= 1 - d.k * e * sst(0.4, 0.62, vn2(u * 3.2 / px + 3, v * 75 / px + 9)) * sst(th - 0.05, th + 0.35, 1.25 - a);
    }
    const dens = dens0 * (0.86 + 0.14 * vn2(xx * f3 + 51, yy * f3 + 23));
    const pool = 1 + 0.14 * (1 - sst(th + 0.05, th + 0.4, a));      // ink pools along the stroke edges
    const al = Math.min(1, m * dens * pool * alpha);
    const k = (yy * S + xx) * 4; od[k] = 14; od[k + 1] = 12; od[k + 2] = 11; od[k + 3] = al * 255;
  }
  q.putImageData(out, 0, 0);
  // bleed: wet ink wicks into the fibres (blurred halo under the stroke), then the stroke itself
  g.save();
  g.globalAlpha = 0.12 + 0.3 * wet; g.filter = `blur(${Math.max(0.8, px * (0.008 + 0.014 * wet)).toFixed(2)}px)`;
  g.drawImage(c, 0, 0, S, S, x - S / 2, y - S / 2, S, S);
  g.filter = 'none'; g.globalAlpha = 1;
  g.drawImage(c, 0, 0, S, S, x - S / 2, y - S / 2, S, S);
  g.restore();
}
/** Seal impression: 'white' (白文, red ground) or 'red' (朱文). */
function seal(g, text, x, y, s, style = 'white', r = rng(5)) {
  g.save(); g.translate(x, y); g.rotate((r() - 0.5) * 0.03);
  const red = '#a3241b';
  if (style === 'white') {
    g.fillStyle = red; g.globalAlpha = 0.86; g.fillRect(-s / 2, -s / 2, s, s);
    g.globalCompositeOperation = 'destination-out'; g.globalAlpha = 0.9;
  } else {
    g.strokeStyle = red; g.globalAlpha = 0.85; g.lineWidth = s * 0.07; g.strokeRect(-s / 2 + s * 0.05, -s / 2 + s * 0.05, s * 0.9, s * 0.9);
    g.fillStyle = red;
  }
  const chars = [...text]; const n = chars.length;
  const cols = n <= 2 ? 1 : 2, rows = Math.ceil(n / cols);
  g.font = `${s * 0.88 / rows}px ${LI}`; g.textAlign = 'center'; g.textBaseline = 'middle';
  for (let i = 0; i < n; i++) {
    const col = cols === 1 ? 0 : (i < rows ? 1 : 0); const row = i % rows;
    const cx = cols === 1 ? 0 : (col === 1 ? s * 0.22 : -s * 0.22);
    const cy = -s / 2 + (row + 0.5) * s / rows;
    g.save(); g.translate(cx, cy); g.scale(cols === 1 ? 1 : 0.55, 1); g.fillStyle = style === 'white' ? '#000' : red; g.fillText(chars[i], 0, 0); g.restore();
  }
  g.globalCompositeOperation = 'destination-out'; // worn edges / uneven paste
  for (let k = 0; k < 40; k++) { g.globalAlpha = 0.25 * r(); g.beginPath(); g.arc((r() - 0.5) * s, (r() - 0.5) * s, r() * s * 0.05, 0, 7); g.fill(); }
  g.restore();
}

// ----------------------------------------------------------------------------- 宣纸 calligraphy sheet
/**
 * Half-written calligraphy on xuan paper. Paper is W x H metres; columns run top->bottom (V),
 * written right->left. Returns texture (u: 0 left .. 1 right, v: 0 bottom .. 1 top).
 */
export function calligraphySheet(seed = 11) {
  const W = 2048, H = 1228; // 0.70 x 0.42 m
  const c = canvas(W, H), g = c.getContext('2d', { willReadFrequently: true }); const r = rng(seed);
  g.fillStyle = '#ebe5d6'; g.fillRect(0, 0, W, H);
  mottle(g, W, H, seed, 0.12);
  fibres(g, W, H, seed + 1, 2600, '#b8ad95', 26, 0.10);
  fibres(g, W, H, seed + 2, 900, '#ffffff', 22, 0.16);
  // fold creases forming the column grid (calligraphers fold the sheet)
  const cols = 9, rows = 7; const mx = 120, my = 110; const cw = (W - 2 * mx) / cols, rh = (H - 2 * my) / rows;
  g.save(); g.globalAlpha = 0.07; g.strokeStyle = '#8a8070'; g.lineWidth = 1.4;
  for (let i = 1; i < cols; i++) { const x = mx + i * cw; g.beginPath(); g.moveTo(x, 0); g.lineTo(x + (r() - 0.5) * 6, H); g.stroke(); }
  g.globalAlpha = 0.05; for (let j = 1; j < rows; j++) { const y = my + j * rh; g.beginPath(); g.moveTo(0, y); g.lineTo(W, y + (r() - 0.5) * 4); g.stroke(); }
  g.restore();
  // 蔣捷《虞美人·聽雨》, written by brush (see inkChar) and interrupted mid-line: the writer has just put the brush
  // down on the 笔山 after 「鬢已」 (the poem goes on 「星星也…」)
  const text = '少年聽雨歌樓上紅燭昏羅帳壯年聽雨客舟中江闊雲低斷雁叫西風而今聽雨僧廬下鬢已';
  const chars = [...text];
  // r5 (audit arch#14 / detail#19): one hand in 行楷: character size within +-8 % (simple characters only a touch
  // smaller), weight within +-10 % (inkChar o.hand); the column axis drifts; each column is as wide as its own
  // characters (spacing follows the writing, not a ruled grid); ink density still fades through each load
  const colsL = [];
  for (let k = 0; k < chars.length; k += rows) colsL.push(chars.slice(k, k + rows).map((ch) => ({ ch, sz: rh * 0.9 * (1 + 0.16 * (r() - 0.5)) * (/[一上下]/.test(ch) ? 0.94 : /[中今已]/.test(ch) ? 0.97 : 1) })));
  let ink = 1, xr = W - mx - cw * 0.12, k = 0;
  for (let ci = 0; ci < colsL.length; ci++) {
    const col = colsL[ci];
    const wcol = Math.max(...col.map((c) => c.sz)) * 0.9;
    const x = xr - wcol / 2;
    xr -= wcol + rh * (0.46 + 0.12 * r());                        // gap to the next column
    let y = my + rh * (0.3 + r() * 0.12);
    const lean = (r() - 0.5) * 0.05;                                // the whole column's axis leans a little
    for (let ri = 0; ri < col.length; ri++, k++) {
      const { ch, sz } = col[ri];
      const drift = Math.sin(ri * 0.8 + ci * 1.7) * cw * 0.035 + lean * (y - my);
      inkChar(g, ch, x + drift + (r() - 0.5) * cw * 0.03, y + sz * 0.5, sz, ink, r, XING, { hand: 0.03 });
      y += sz * (1.0 + r() * 0.08) + rh * 0.05;
      ink -= 0.08 + r() * 0.05; if (ink < 0.4 || (k === chars.length - 3)) ink = 0.98 + r() * 0.02;   // re-dip the brush
    }
  }
  // a few ink spots / a smudge near the last character
  speckle(g, W, H, seed + 5, 6, '#151311', 2.2, 0.5);
  // slight warm darkening at the edges (handled paper)
  const grd = g.createRadialGradient(W / 2, H / 2, H * 0.3, W / 2, H / 2, W * 0.62);
  grd.addColorStop(0, 'rgba(0,0,0,0)'); grd.addColorStop(1, 'rgba(120,96,60,0.10)');
  g.fillStyle = grd; g.fillRect(0, 0, W, H);
  return toTex(c, { clamp: true });
}

// ----------------------------------------------------------------------------- ink painting helpers
function leafStroke(g, x, y, ang, len, wid, tone, r) {
  // tapered bamboo leaf: thin start (press), widest at ~35%, sharp tip
  const ca = Math.cos(ang), sa = Math.sin(ang);
  const P = (u, v) => [x + ca * u - sa * v, y + sa * u + ca * v];
  const bend = (r() - 0.5) * wid * 1.4;
  const pts = [P(0, 0), P(len * 0.3, wid * 0.55 + bend * 0.3), P(len * 0.75, wid * 0.32 + bend), P(len, bend * 1.2), P(len * 0.72, -wid * 0.28 + bend), P(len * 0.28, -wid * 0.5 + bend * 0.3)];
  const path = () => {
    g.beginPath(); g.moveTo(...pts[0]);
    g.quadraticCurveTo(...pts[1], ...P(len * 0.55, wid * 0.45 + bend * 0.6));
    g.quadraticCurveTo(...pts[2], ...pts[3]);
    g.quadraticCurveTo(...pts[4], ...P(len * 0.5, -wid * 0.4 + bend * 0.6));
    g.quadraticCurveTo(...pts[5], ...pts[0]); g.closePath();
  };
  const col = `rgba(${18 + tone * 70},${17 + tone * 66},${16 + tone * 60},1)`;
  g.save(); g.filter = 'blur(1.6px)'; g.globalAlpha = 0.3; g.fillStyle = col; path(); g.fill(); g.restore();
  g.save(); g.globalAlpha = 0.72 + 0.25 * (1 - tone); g.fillStyle = col; path(); g.fill();
  // dry brush texture along the leaf
  g.globalCompositeOperation = 'destination-out'; g.globalAlpha = 0.18 + tone * 0.2; g.strokeStyle = '#000'; g.lineWidth = 0.7;
  for (let i = 0; i < 4; i++) { const v = (r() - 0.5) * wid * 0.6; g.beginPath(); g.moveTo(...P(len * 0.15, v)); g.lineTo(...P(len * 0.85, v * 0.4 + bend)); g.stroke(); }
  g.restore();
}
function stemSegment(g, x0, y0, x1, y1, w, tone, r) {
  const col = (a) => `rgba(${30 + tone * 70},${28 + tone * 66},${26 + tone * 60},${a})`;
  const dx = x1 - x0, dy = y1 - y0, L = Math.hypot(dx, dy), nx = -dy / L, ny = dx / L;
  g.save();
  g.filter = 'blur(1.2px)'; g.fillStyle = col(0.25);
  g.beginPath(); g.moveTo(x0 + nx * w * 0.55, y0 + ny * w * 0.55); g.lineTo(x1 + nx * w * 0.5, y1 + ny * w * 0.5); g.lineTo(x1 - nx * w * 0.5, y1 - ny * w * 0.5); g.lineTo(x0 - nx * w * 0.55, y0 - ny * w * 0.55); g.fill();
  g.filter = 'none';
  // edges darker than centre (rounded stem)
  const grd = g.createLinearGradient(x0 + nx * w / 2, y0 + ny * w / 2, x0 - nx * w / 2, y0 - ny * w / 2);
  grd.addColorStop(0, col(0.85)); grd.addColorStop(0.3, col(0.55)); grd.addColorStop(0.55, col(0.42)); grd.addColorStop(1, col(0.9));
  g.fillStyle = grd;
  g.beginPath(); g.moveTo(x0 + nx * w * 0.5, y0 + ny * w * 0.5); g.lineTo(x1 + nx * w * 0.46, y1 + ny * w * 0.46); g.lineTo(x1 - nx * w * 0.46, y1 - ny * w * 0.46); g.lineTo(x0 - nx * w * 0.5, y0 - ny * w * 0.5); g.fill();
  g.globalCompositeOperation = 'destination-out'; g.globalAlpha = 0.35; g.strokeStyle = '#000'; g.lineWidth = 0.9;
  for (let i = 0; i < 6; i++) { const t = (r() - 0.5) * w * 0.7; g.beginPath(); g.moveTo(x0 + nx * t, y0 + ny * t); g.lineTo(x1 + nx * (t + (r() - 0.5) * 3), y1 + ny * (t + (r() - 0.5) * 3)); g.stroke(); }
  g.restore();
  // node mark (节): small dark '乙' accent across the joint
  g.save(); g.fillStyle = col(0.9); g.lineCap = 'round'; g.strokeStyle = col(0.9); g.lineWidth = w * 0.18;
  g.beginPath(); g.moveTo(x1 + nx * w * 0.55, y1 + ny * w * 0.55 + 2); g.quadraticCurveTo(x1, y1 - 3, x1 - nx * w * 0.6, y1 - ny * w * 0.6 + 3); g.stroke();
  g.restore();
}

/** Ink bamboo in rain (雨竹) painting with inscription & seals, drawn into a rect. */
function paintBamboo(g, X, Y, W, H, seed) {
  const r = rng(seed);
  // faint wet wash of mist behind (淡墨渲染), heavier at the bottom
  g.save(); const wash = g.createLinearGradient(0, Y + H * 0.45, 0, Y + H);
  wash.addColorStop(0, 'rgba(60,56,50,0)'); wash.addColorStop(1, 'rgba(60,56,50,0.10)'); g.fillStyle = wash; g.fillRect(X, Y, W, H); g.restore();
  const stems = [
    { x: X + W * 0.36, lean: 0.07, w: W * 0.034, tone: 0.0, top: Y + H * 0.04 },
    { x: X + W * 0.46, lean: 0.15, w: W * 0.026, tone: 0.3, top: Y + H * 0.13 },
    { x: X + W * 0.25, lean: -0.04, w: W * 0.021, tone: 0.62, top: Y + H * 0.26 },
    { x: X + W * 0.54, lean: 0.22, w: W * 0.014, tone: 0.75, top: Y + H * 0.42 },
  ];
  const leaves = []; const nodes = [];
  for (const s of stems) {
    let y = Y + H * 1.02, x = s.x; let segL = H * (0.06 + r() * 0.015);
    while (y > s.top) {
      const y1 = Math.max(s.top, y - segL * (0.85 + r() * 0.3)); const x1 = x + (y - y1) * s.lean * (0.6 + r() * 0.5);
      nodes.push({ x0: x, y0: y, x1, y1, s });
      x = x1; y = y1; segL *= 1.05;
    }
  }
  // twigs with drooping leaf clusters (个 / 介 groups) from upper nodes
  for (const n of nodes) {
    if (n.y1 > Y + H * 0.8 || r() < 0.3) continue;
    const s = n.s; const side = r() < 0.5 ? -1 : 1;
    const tl = W * (0.06 + r() * 0.12) * (1 - s.tone * 0.3);
    const tx = n.x1 + side * tl, ty = n.y1 - tl * (0.3 + r() * 0.4);
    leaves.push({ kind: 'twig', x0: n.x1, y0: n.y1, x1: tx, y1: ty, w: s.w * 0.14, tone: s.tone });
    const groups = 1 + (r() < 0.5 ? 1 : 0);
    for (let gi = 0; gi < groups; gi++) {
      const gx = gi ? (n.x1 + tx) / 2 : tx, gy = gi ? (n.y1 + ty) / 2 : ty;
      const cnt = 3 + Math.floor(r() * 3);
      const base = Math.PI / 2 + side * (0.35 + r() * 0.5);           // drooping (rain)
      for (let i = 0; i < cnt; i++) {
        const ang = base + (i - (cnt - 1) / 2) * (0.22 + r() * 0.12) + (r() - 0.5) * 0.15;
        const len = W * (0.085 + r() * 0.075) * (1 - s.tone * 0.25);
        const tone = Math.min(0.95, s.tone + (r() < 0.25 ? 0.3 : 0) + (r() - 0.5) * 0.1);
        leaves.push({ kind: 'leaf', x: gx + (r() - 0.5) * 4, y: gy + (r() - 0.5) * 4, ang, len, wid: len * (0.13 + r() * 0.05), tone });
      }
    }
  }
  // paint back to front: pale leaves, stems by tone, dark leaves
  const drawLeaves = (pred) => { for (const L of leaves) if (pred(L)) {
    if (L.kind === 'twig') { g.save(); g.strokeStyle = `rgba(${30 + L.tone * 70},${28 + L.tone * 66},${26 + L.tone * 60},0.82)`; g.lineWidth = Math.max(1.2, L.w); g.lineCap = 'round';
      g.beginPath(); g.moveTo(L.x0, L.y0); g.quadraticCurveTo((L.x0 + L.x1) / 2, Math.min(L.y0, L.y1) - 6, L.x1, L.y1); g.stroke(); g.restore(); }
    else leafStroke(g, L.x, L.y, L.ang, L.len, L.wid, L.tone, r);
  } };
  drawLeaves((L) => L.tone > 0.5);
  for (const s of [...stems].sort((a, b) => b.tone - a.tone)) for (const n of nodes) if (n.s === s) stemSegment(g, n.x0, n.y0, n.x1, n.y1, s.w * (1 - (Y + H - n.y1) / H * 0.25), s.tone, r);
  drawLeaves((L) => L.tone <= 0.5);
  // low slope with grass tufts at the base
  g.save(); g.globalAlpha = 0.16; g.fillStyle = '#3a3630'; g.filter = 'blur(2px)';
  g.beginPath(); g.ellipse(X + W * 0.36, Y + H * 0.995, W * 0.34, H * 0.022, 0, Math.PI, 0); g.fill(); g.restore();
  for (let i = 0; i < 9; i++) leafStroke(g, X + W * (0.14 + r() * 0.42), Y + H * 0.99, -Math.PI / 2 + (r() - 0.5) * 1.5, W * (0.04 + r() * 0.04), W * 0.007, 0.35 + r() * 0.45, r);
}

/** Full hanging scroll (立轴) texture incl. mounting. Physical 0.56 x 1.92 m. */
export function hangingScroll(seed = 21) {
  const W = 900, H = 3086; // px; 0.56 m x 1.92 m
  const c = canvas(W, H), g = c.getContext('2d', { willReadFrequently: true }); const r = rng(seed);
  const mpp = 1.92 / H; const px = (m) => m / mpp;
  // mounting silk (天头/地头): pale blue-grey damask
  g.fillStyle = '#a9b0ab'; g.fillRect(0, 0, W, H);
  mottle(g, W, H, seed, 0.10);
  // faint woven damask pattern (small roundels)
  g.save(); g.globalAlpha = 0.06; g.strokeStyle = '#e8ece6'; g.lineWidth = 1.2;
  for (let y = 10; y < H; y += 46) for (let x = (y / 46 % 2) * 23; x < W; x += 46) { g.beginPath(); g.arc(x, y, 9, 0, Math.PI * 2); g.stroke(); }
  g.restore();
  const top = px(0.50), bot = px(0.30), side = px(0.055), gs = px(0.035);
  // 隔水 + side borders: warm beige silk
  g.fillStyle = '#c7b897'; g.fillRect(side - px(0.012), top, W - 2 * side + px(0.024), H - top - bot);
  mottle(g, W, H, seed + 3, 0.05);
  // painting core: aged silk
  const pX = side + px(0.012), pY = top + gs, pW = W - 2 * pX, pH = H - top - bot - 2 * gs;
  g.fillStyle = '#cdb994'; g.fillRect(pX, pY, pW, pH);
  g.save(); g.beginPath(); g.rect(pX, pY, pW, pH); g.clip();
  mottle(g, W, H, seed + 7, 0.16);
  fibres(g, W, H, seed + 8, 500, '#8a7552', 30, 0.07);
  // age darkening / foxing
  speckle(g, W, H, seed + 9, 120, '#7a5e3a', 3, 0.10);
  paintBamboo(g, pX, pY, pW, pH, seed + 11);
  // inscription: two columns at upper right, + seals
  const lines = ['一夜瀟瀟雨', '滿窗疏竹聲', '聽雨園主人寫'];
  let x = pX + pW * 0.86; const fs = pW * 0.085;
  lines.forEach((ln, li) => {
    let y = pY + pH * 0.06 + (li === 2 ? fs * 0.6 : 0); const s = li === 2 ? fs * 0.72 : fs;
    for (const ch of ln) { inkChar(g, ch, x, y, s, 0.9 - r() * 0.15, r); y += s * 1.02; }
    if (li === 2) { seal(g, '聽雨', x, y + s * 0.4, s * 1.05, 'white', r); seal(g, '主人', x, y + s * 1.55, s * 0.95, 'red', r); }
    x -= fs * 1.25;
  });
  seal(g, '清玩', pX + pW * 0.07, pY + pH * 0.95, fs * 0.9, 'red', r);   // collector's seal, lower left
  g.restore();
  // mounting edges shadow lines
  g.save(); g.globalAlpha = 0.25; g.strokeStyle = '#4e463a'; g.lineWidth = 2; g.strokeRect(pX, pY, pW, pH); g.restore();
  // 惊燕 two hanging strips on the 天头
  g.save(); g.fillStyle = '#bfb08e';
  for (const fx of [0.36, 0.64]) { g.globalAlpha = 0.9; g.fillRect(W * fx - px(0.009), 0, px(0.018), top * 0.98); g.globalAlpha = 0.25; g.fillStyle = '#5a5244'; g.fillRect(W * fx + px(0.009), 0, 2, top * 0.98); g.fillStyle = '#bfb08e'; }
  g.restore();
  // overall gentle age/dust gradient (top darker from smoke)
  const grd = g.createLinearGradient(0, 0, 0, H); grd.addColorStop(0, 'rgba(70,58,40,0.16)'); grd.addColorStop(0.5, 'rgba(70,58,40,0.02)'); grd.addColorStop(1, 'rgba(70,58,40,0.08)');
  g.fillStyle = grd; g.fillRect(0, 0, W, H);
  return toTex(c, { clamp: true });
}

/** Small ink landscape on silk for screen panels (one long canvas, split across panels by UV). */
/** Old painted silk: tea-coloured yellowing (strongest at the edges and where hands and smoke reached), foxing,
 *  a faint silk weave, worn creases and a few small splits where the brittle silk has torn along the weft. */
function ageSilk(g, W, H, seed, r) {
  g.save();
  g.globalCompositeOperation = 'multiply';
  const grd = g.createRadialGradient(W / 2, H * 0.45, H * 0.2, W / 2, H * 0.5, W * 0.62);
  grd.addColorStop(0, 'rgb(246,236,212)'); grd.addColorStop(1, 'rgb(206,182,138)');
  g.fillStyle = grd; g.fillRect(0, 0, W, H);
  const top = g.createLinearGradient(0, 0, 0, H * 0.25); top.addColorStop(0, 'rgba(170,140,100,0.5)'); top.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = top; g.fillRect(0, 0, W, H * 0.25);
  g.globalCompositeOperation = 'source-over';
  // foxing spots
  for (let i = 0; i < 70; i++) { const x = r() * W, y = r() * H, rad = 1 + r() * 5; g.fillStyle = `rgba(${120 + r() * 30},${86 + r() * 20},${46},${0.06 + r() * 0.16})`; g.beginPath(); g.ellipse(x, y, rad * (1 + r()), rad, r() * 3, 0, 7); g.fill(); }
  // faint weave
  g.globalAlpha = 0.05; g.fillStyle = '#5a4a30'; for (let y = 0; y < H; y += 3) g.fillRect(0, y, W, 1); for (let x = 0; x < W; x += 3) g.fillRect(x, 0, 1, H);
  g.globalAlpha = 1;
  // worn vertical creases (the leaves are folded for storage) and small weft splits with frayed, darker edges
  for (let i = 0; i < 6; i++) { const x = W * (0.08 + r() * 0.84); g.strokeStyle = `rgba(255,248,230,${0.12 + r() * 0.1})`; g.lineWidth = 2; g.beginPath(); g.moveTo(x, 0); g.lineTo(x + (r() - 0.5) * 20, H); g.stroke(); }
  for (let i = 0; i < 5; i++) {
    const x = W * (0.1 + r() * 0.8), y = H * (0.25 + r() * 0.65), L = 14 + r() * 40;
    g.strokeStyle = 'rgba(60,48,34,0.75)'; g.lineWidth = 1.6 + r() * 1.2; g.beginPath(); g.moveTo(x, y);
    for (let k = 1; k <= 6; k++) g.lineTo(x + L * k / 6, y + (r() - 0.5) * 3);
    g.stroke();
    g.strokeStyle = 'rgba(236,222,190,0.5)'; g.lineWidth = 1; g.beginPath(); g.moveTo(x - 2, y + 2.5); g.lineTo(x + L + 2, y + 2 + (r() - 0.5) * 3); g.stroke();
  }
  g.restore();
}
export function screenSilk(seed = 41) {
  const W = 1536, H = 768; const c = canvas(W, H), g = c.getContext('2d', { willReadFrequently: true }); const r = rng(seed);
  g.fillStyle = '#d9cfb6'; g.fillRect(0, 0, W, H); mottle(g, W, H, seed, 0.12); fibres(g, W, H, seed + 1, 800, '#9c8b6a', 24, 0.06);
  // distant mountains: layered ridges with wash
  for (let layer = 0; layer < 4; layer++) {
    const base = H * (0.42 + layer * 0.12), amp = H * (0.16 - layer * 0.025), tone = 0.85 - layer * 0.18;
    g.save(); g.filter = `blur(${3 - layer * 0.6}px)`;
    const grd = g.createLinearGradient(0, base - amp, 0, base + H * 0.2);
    grd.addColorStop(0, `rgba(${60 + tone * 90},${62 + tone * 85},${58 + tone * 75},${0.55 - layer * 0.05})`); grd.addColorStop(1, 'rgba(120,115,100,0)');
    g.fillStyle = grd; g.beginPath(); g.moveTo(0, H);
    let ph = r() * 10;
    for (let x = 0; x <= W; x += 8) { const y = base - amp * (0.5 + 0.35 * Math.sin(x * 0.006 + ph) + 0.2 * Math.sin(x * 0.019 + ph * 2) + 0.08 * Math.sin(x * 0.07)); g.lineTo(x, y); }
    g.lineTo(W, H); g.fill(); g.restore();
  }
  // mist band + a boat
  g.save(); g.globalAlpha = 0.5; g.fillStyle = '#e6dcc4'; g.fillRect(0, H * 0.72, W, H * 0.05); g.restore();
  g.save(); g.fillStyle = 'rgba(30,28,25,0.7)'; g.beginPath(); g.ellipse(W * 0.62, H * 0.8, 22, 4, 0, 0, Math.PI); g.fill(); g.fillRect(W * 0.62 - 1, H * 0.8 - 18, 2, 18); g.restore();
  ageSilk(g, W, H, seed + 50, r);
  return toTex(c, { clamp: true });
}

// ----------------------------------------------------------------------------- books atlas
/**
 * Atlas 1024²: regions (u0,v0,u1,v1 in 0..1, v up):
 *  cloth   indigo 函套 cloth
 *  caseEnd[i] the visible end of a cased set (page edges framed in blue) (4 variants)
 *  bookEnd[i] loose thread-bound books end (4 variants)
 *  caseTop[i] 函 top with title slip (4 variants)
 *  cover[i] loose book cover with title slip (4 variants)
 *  scroll  rolled scroll mounting silk
 */
export function bookAtlas(seed = 31) {
  // r3b: painted at 2x (2048 px) in the same 1024 logical layout: page edges, stitching and title slips stay crisp at 0.6 m
  const S = 1024, RES = 2; const c = canvas(S * RES, S * RES), g = c.getContext('2d', { willReadFrequently: true }); const r = rng(seed);
  g.scale(RES, RES);
  const R = {}; const rect = (x, y, w, h) => [x / S, 1 - (y + h) / S, (x + w) / S, 1 - y / S];
  // cloth (0,0,512,256)
  const cloth = (x, y, w, h, base = '#26324a') => {
    g.fillStyle = base; g.fillRect(x, y, w, h);
    g.save(); g.beginPath(); g.rect(x, y, w, h); g.clip();
    g.globalAlpha = 0.12; g.strokeStyle = '#8c9ab8'; g.lineWidth = 1;
    for (let i = x; i < x + w; i += 3) { g.beginPath(); g.moveTo(i, y); g.lineTo(i, y + h); g.stroke(); }
    g.globalAlpha = 0.08; for (let j = y; j < y + h; j += 3) { g.beginPath(); g.moveTo(x, j); g.lineTo(x + w, j); g.stroke(); }
    g.restore();
  };
  cloth(0, 0, 512, 256); R.cloth = rect(4, 4, 504, 248);
  // case ends (512,0)-(1024,256): 4 variants 128x256 each? use 256x128 cells (w along u = case width)
  R.caseEnd = []; R.bookEnd = []; R.caseTop = []; R.cover = [];
  const titles = ['史記', '文選', '杜工部集', '陶淵明集', '世說新語', '本草綱目', '東坡志林', '昭明文選'];
  const cellW = 256, cellH = 128;
  for (let i = 0; i < 4; i++) {
    const x = 512 + (i % 2) * cellW, y = Math.floor(i / 2) * cellH;
    const base = ['#243049', '#2b3a52', '#1f2a40', '#33425a'][i];
    cloth(x, y, cellW, cellH, base);
    // page block inside the frame
    const fx = x + 10, fy = y + 12, fw = cellW - 20, fh = cellH - 24;
    g.fillStyle = '#d8ccae'; g.fillRect(fx, fy, fw, fh);
    const vols = 3 + (i % 3); const vh = fh / vols;
    for (let v = 0; v < vols; v++) {
      const yy = fy + v * vh;
      g.fillStyle = ['#d9cdb0', '#d2c4a4', '#ddd2b8'][v % 3]; g.fillRect(fx, yy, fw, vh);
      g.globalAlpha = 0.25; g.strokeStyle = '#8f7f60'; g.lineWidth = 0.5;
      for (let l = 2; l < vh - 2; l += 1.6) { g.beginPath(); g.moveTo(fx, yy + l); g.lineTo(fx + fw, yy + l + (r() - 0.5)); g.stroke(); }
      g.globalAlpha = 0.85; g.fillStyle = '#6b5236'; g.fillRect(fx, yy, fw, 1.6); g.fillRect(fx, yy + vh - 1.6, fw, 1.6);  // covers
      g.globalAlpha = 1;
    }
    // 书根 title written on bottom edge of top volume
    g.save(); g.fillStyle = '#2b241b'; g.globalAlpha = 0.65; g.font = `${vh * 0.6}px ${KAI}`; g.textBaseline = 'middle'; g.fillText(titles[i].slice(0, 2), fx + fw * 0.08, fy + vh * 0.5); g.restore();
    R.caseEnd.push(rect(x, y, cellW, cellH));
  }
  // loose books end (0,256)-(512,384): 4 variants 128x128
  for (let i = 0; i < 4; i++) {
    const x = (i % 4) * 128, y = 256, w = 128, h = 128;
    const vols = 4 + i; const vh = h / vols;
    for (let v = 0; v < vols; v++) {
      const yy = y + v * vh;
      g.fillStyle = ['#d6c8a6', '#cdbd98', '#dccfb2', '#c9b88f'][(v + i) % 4]; g.fillRect(x, yy, w, vh);
      g.globalAlpha = 0.3; g.strokeStyle = '#7f6c4c'; g.lineWidth = 0.5;
      for (let l = 1.5; l < vh - 1.5; l += 1.4) { g.beginPath(); g.moveTo(x, yy + l); g.lineTo(x + w, yy + l + (r() - 0.5)); g.stroke(); }
      g.globalAlpha = 0.9; g.fillStyle = ['#7b6646', '#5f4b33', '#8a7350'][v % 3]; g.fillRect(x, yy, w, 1.4); g.fillRect(x, yy + vh - 1.4, w, 1.4);
      g.globalAlpha = 1;
    }
    R.bookEnd.push(rect(x, y, w, h));
  }
  // case tops with title slip (512,256)-(1024,512): 4 variants 256x128
  for (let i = 0; i < 4; i++) {
    const x = 512 + (i % 2) * 256, y = 256 + Math.floor(i / 2) * 128;
    cloth(x, y, 256, 128, ['#243049', '#2b3a52', '#1f2a40', '#33425a'][i]);
    // slip (书签) near left edge, along v
    g.fillStyle = '#e4dbc5'; g.fillRect(x + 18, y + 14, 40, 100);
    g.save(); g.fillStyle = '#1e1a15'; g.font = `24px ${KAI}`; g.textAlign = 'center'; g.textBaseline = 'middle';
    [...titles[i + 4]].slice(0, 4).forEach((ch, k) => g.fillText(ch, x + 38, y + 28 + k * 23));
    g.restore();
    // bone clasps on the fore edge
    g.fillStyle = '#d9d0bb'; g.fillRect(x + 240, y + 30, 10, 14); g.fillRect(x + 240, y + 84, 10, 14);
    R.caseTop.push(rect(x, y, 256, 128));
  }
  // loose book covers (0,384)-(512,512): 4 variants 128x128 (tea-coloured paper + slip)
  for (let i = 0; i < 4; i++) {
    const x = i * 128, y = 384;
    g.fillStyle = ['#b49a6a', '#a68d60', '#c0a878', '#9c875d'][i]; g.fillRect(x, y, 128, 128);
    mottle(g, 128, 128, seed + i, 0.02);
    g.fillStyle = '#e8dfc8'; g.fillRect(x + 12, y + 10, 22, 76);
    g.save(); g.fillStyle = '#211c16'; g.font = `17px ${KAI}`; g.textAlign = 'center';
    [...titles[i]].forEach((ch, k) => g.fillText(ch, x + 23, y + 26 + k * 18)); g.restore();
    // stitching on the spine side (right edge)
    g.fillStyle = '#efe8d8'; for (let k = 0; k < 4; k++) g.fillRect(x + 116, y + 14 + k * 32, 8, 1.6);
    R.cover.push(rect(x, y, 128, 128));
  }
  // scroll mounting silk (0,512)-(512,768)
  g.fillStyle = '#b6b29f'; g.fillRect(0, 512, 512, 256); mottle(g, 512, 256, seed + 9, 0.08);
  g.fillStyle = '#cdbf9c'; g.fillRect(0, 640, 512, 128);
  R.scroll = rect(0, 512, 512, 128); R.scrollB = rect(0, 640, 512, 128);
  // 织锦 brocade wrapper strip (512,512)-(1024,768)
  g.fillStyle = '#5a3b2a'; g.fillRect(512, 512, 512, 256);
  g.save(); g.globalAlpha = 0.35; g.strokeStyle = '#c8a565'; g.lineWidth = 2;
  for (let y = 520; y < 768; y += 24) for (let x = 520; x < 1024; x += 24) { g.beginPath(); g.arc(x, y, 6, 0, Math.PI * 2); g.stroke(); }
  g.restore();
  R.brocade = rect(512, 512, 512, 256);
  mottle(g, S, S, seed + 99, 0.04);
  return { tex: toTex(c, { clamp: true }), R };
}

// ----------------------------------------------------------------------------- qin lacquer
/** Black lacquer with 蛇腹断 / 流水断 cracks. Returns {map, rough}. u along qin length (1.22 m). */
export function qinLacquer(seed = 51) {
  const W = 2048, H = 384; const r = rng(seed);
  const c = canvas(W, H), g = c.getContext('2d', { willReadFrequently: true });
  const rc = canvas(W, H), gr = rc.getContext('2d', { willReadFrequently: true });
  g.fillStyle = '#0d0b0a'; g.fillRect(0, 0, W, H);
  gr.fillStyle = '#383838'; gr.fillRect(0, 0, W, H); // roughness ~0.22
  mottle(g, W, H, seed, 0.05);
  // worn areas showing brown 鹿角灰/朱 underlayer (where hands rest)
  for (const [cx, cy, rr] of [[W * 0.18, H * 0.55, 90], [W * 0.62, H * 0.45, 160], [W * 0.88, H * 0.5, 70]]) {
    const grd = g.createRadialGradient(cx, cy, 0, cx, cy, rr); grd.addColorStop(0, 'rgba(70,40,26,0.45)'); grd.addColorStop(1, 'rgba(70,40,26,0)');
    g.fillStyle = grd; g.fillRect(cx - rr, cy - rr, rr * 2, rr * 2);
    const g2 = gr.createRadialGradient(cx, cy, 0, cx, cy, rr); g2.addColorStop(0, 'rgba(10,10,10,0.6)'); g2.addColorStop(1, 'rgba(10,10,10,0)');
    gr.fillStyle = g2; gr.fillRect(cx - rr, cy - rr, rr * 2, rr * 2);   // polished smoother
  }
  // transverse snake-belly cracks
  const crack = (x, wob) => {
    g.beginPath(); gr.beginPath(); let y = -4; let xx = x; g.moveTo(xx, y); gr.moveTo(xx, y);
    while (y < H + 4) { y += 6 + r() * 14; xx += (r() - 0.5) * wob; g.lineTo(xx, y); gr.lineTo(xx, y); }
    g.stroke(); gr.stroke();
  };
  g.lineWidth = 1.1; gr.lineWidth = 1.6;
  let x = 30; while (x < W - 20) {
    g.strokeStyle = `rgba(${55 + r() * 30},${48 + r() * 20},${40 + r() * 15},${0.35 + r() * 0.35})`; gr.strokeStyle = 'rgba(150,150,150,0.8)';
    crack(x, 7); x += 14 + r() * 34;
    if (r() < 0.3) { g.lineWidth = 0.6; crack(x - 6, 12); g.lineWidth = 1.1; }
  }
  // fine longitudinal 流水断 near the edges
  g.lineWidth = 0.7; g.strokeStyle = 'rgba(60,52,44,0.25)';
  for (let i = 0; i < 18; i++) { const y = r() < 0.5 ? r() * H * 0.2 : H - r() * H * 0.2; g.beginPath(); g.moveTo(r() * W, y); g.lineTo(r() * W, y + (r() - 0.5) * 8); g.stroke(); }
  // 徽 mother-of-pearl dots: painted on the "outer" long edge (v near 0.86)
  const huiF = [1 / 8, 1 / 6, 1 / 5, 1 / 4, 1 / 3, 2 / 5, 1 / 2, 3 / 5, 2 / 3, 3 / 4, 4 / 5, 5 / 6, 7 / 8];
  const yueshan = 0.035 * W / 1.22, longyin = (1.22 - 0.03) * W / 1.22; const sl = longyin - yueshan;
  for (const f of huiF) {
    const hx = yueshan + f * sl; const rr = f === 0.5 ? 6.5 : 5;
    const grd = g.createRadialGradient(hx - 1, H * 0.84 - 1, 0, hx, H * 0.84, rr);
    grd.addColorStop(0, '#f4f2ea'); grd.addColorStop(0.6, '#d8dad6'); grd.addColorStop(1, '#9fa6a8');
    g.fillStyle = grd; g.beginPath(); g.arc(hx, H * 0.84, rr, 0, Math.PI * 2); g.fill();
    gr.fillStyle = '#202020'; gr.beginPath(); gr.arc(hx, H * 0.84, rr, 0, Math.PI * 2); gr.fill();
  }
  // ORM packing for the material library (R = AO 1, G = roughness, B = metal 0)
  const oc = canvas(W, H), go = oc.getContext('2d', { willReadFrequently: true }); go.drawImage(rc, 0, 0);
  const id = go.getImageData(0, 0, W, H); for (let i = 0; i < id.data.length; i += 4) { id.data[i + 1] = id.data[i]; id.data[i] = 255; id.data[i + 2] = 0; id.data[i + 3] = 255; }
  go.putImageData(id, 0, 0);
  return { map: toTex(c, { clamp: true }), rough: toTex(rc, { srgb: false, clamp: true }), orm: toTex(oc, { srgb: false, clamp: true }), huiF, yueshan: 0.035, longyin: 1.19 };
}

// ----------------------------------------------------------------------------- cane & mats
/** 藤屉 fine cane weave (hexagonal) — map + bump. One tile = 0.08 m. */
export function caneWeave(seed = 61) {
  const S = 512; const c = canvas(S, S), g = c.getContext('2d', { willReadFrequently: true }); const b = canvas(S, S), gb = b.getContext('2d', { willReadFrequently: true });
  g.fillStyle = '#2a2016'; g.fillRect(0, 0, S, S); gb.fillStyle = '#000'; gb.fillRect(0, 0, S, S);
  const r = rng(seed); const sp = S / 12;
  const strand = (ang) => {
    const ca = Math.cos(ang), sa = Math.sin(ang);
    for (let k = -30; k <= 30; k++) {
      const off = k * sp; const ox = -sa * off + S / 2, oy = ca * off + S / 2;
      for (const [gg, colA, colB, wd] of [[g, '#c9a96e', '#8d6c3e', sp * 0.36], [gb, '#ffffff', '#888888', sp * 0.36]]) {
        gg.save(); gg.lineCap = 'butt';
        gg.strokeStyle = colB; gg.lineWidth = wd; gg.beginPath(); gg.moveTo(ox - ca * S * 1.5, oy - sa * S * 1.5); gg.lineTo(ox + ca * S * 1.5, oy + sa * S * 1.5); gg.stroke();
        gg.strokeStyle = colA; gg.lineWidth = wd * 0.55; gg.globalAlpha = gg === g ? 0.8 + r() * 0.2 : 1; gg.beginPath(); gg.moveTo(ox - ca * S * 1.5, oy - sa * S * 1.5); gg.lineTo(ox + ca * S * 1.5, oy + sa * S * 1.5); gg.stroke();
        gg.restore();
      }
    }
  };
  strand(0); strand(Math.PI / 3); strand(-Math.PI / 3);
  mottle(g, S, S, seed, 0.12);
  return { map: toTex(c), bump: toTex(b, { srgb: false }) };
}
/** 凉席 fine bamboo-strip mat. tile 0.2 m. */
export function bambooMat(seed = 62) {
  const S = 512; const c = canvas(S, S), g = c.getContext('2d', { willReadFrequently: true }); const r = rng(seed);
  const b = canvas(S, S), gb = b.getContext('2d', { willReadFrequently: true });
  const sw = S / 34;
  for (let i = 0; i < 34; i++) {
    const t = r(); g.fillStyle = `rgb(${178 + t * 34},${146 + t * 30},${92 + t * 24})`; g.fillRect(0, i * sw, S, sw - 1);
    g.fillStyle = 'rgba(90,64,30,0.5)'; g.fillRect(0, i * sw + sw - 1.2, S, 1.2);
    const grd = gb.createLinearGradient(0, i * sw, 0, i * sw + sw); grd.addColorStop(0, '#666'); grd.addColorStop(0.5, '#fff'); grd.addColorStop(1, '#555');
    gb.fillStyle = grd; gb.fillRect(0, i * sw, S, sw);
    // nodes
    for (let k = 0; k < 2; k++) { const x = r() * S; g.fillStyle = 'rgba(120,90,45,0.5)'; g.fillRect(x, i * sw, 3, sw - 1); }
  }
  // crossing threads every 4 cm
  g.fillStyle = 'rgba(80,58,30,0.28)'; gb.fillStyle = '#bbb';
  for (let x = S * 0.25; x < S; x += S / 2) { g.fillRect(x, 0, 2, S); gb.fillRect(x, 0, 2, S); }
  mottle(g, S, S, seed, 0.06);
  return { map: toTex(c), bump: toTex(b, { srgb: false }) };
}

// ----------------------------------------------------------------------------- textiles
/** Satin with woven roundel pattern (quilt / cushion). tile 0.36 m. */
export function satinPattern(seed, base, motif, o = {}) {
  const S = 512; const c = canvas(S, S), g = c.getContext('2d', { willReadFrequently: true }); const r = rng(seed);
  g.fillStyle = base; g.fillRect(0, 0, S, S);
  mottle(g, S, S, seed, 0.06);
  g.save(); g.strokeStyle = motif; g.fillStyle = motif; g.globalAlpha = o.alpha ?? 0.45; g.lineWidth = 2.2;
  const step = S / (o.n || 4);
  for (let j = 0; j < (o.n || 4); j++) for (let i = 0; i < (o.n || 4); i++) {
    const cx = (i + 0.5 + (j % 2) * 0.5) * step, cy = (j + 0.5) * step; const rr = step * 0.3;
    if (o.jit) g.globalAlpha = (o.alpha ?? 0.45) * (0.7 + 0.45 * r());   // r3b: worn / unevenly dyed motifs
    for (const [dx, dy] of [[0, 0], [S, 0], [-S, 0]]) {
      g.beginPath(); g.arc(cx + dx, cy + dy, rr, 0, Math.PI * 2); g.stroke();
      for (let k = 0; k < 8; k++) { const a = k * Math.PI / 4; g.beginPath(); g.ellipse(cx + dx + Math.cos(a) * rr * 0.55, cy + dy + Math.sin(a) * rr * 0.55, rr * 0.28, rr * 0.12, a, 0, Math.PI * 2); g.fill(); }
      g.beginPath(); g.arc(cx + dx, cy + dy, rr * 0.18, 0, Math.PI * 2); g.fill();
    }
  }
  // small cloud dots between
  g.globalAlpha = (o.alpha ?? 0.45) * 0.6;
  for (let j = 0; j < (o.n || 4); j++) for (let i = 0; i < (o.n || 4); i++) { const cx = (i + (j % 2) * 0.5) * step, cy = j * step; g.beginPath(); g.arc(cx, cy, step * 0.06, 0, Math.PI * 2); g.fill(); }
  g.restore();
  // weave sheen lines
  g.save(); g.globalAlpha = 0.05; g.strokeStyle = '#fff'; for (let y = 0; y < S; y += 2) { g.beginPath(); g.moveTo(0, y); g.lineTo(S, y); g.stroke(); } g.restore();
  if (o.fade) mottle(g, S, S, seed + 5, o.fade, [2, 5, 11]);   // r3b: sun-faded, washed patches
  void r;
  return toTex(c);
}
/** Plain-weave silk / cotton with slubs. */
export function plainCloth(seed, base, o = {}) {
  const S = 256; const c = canvas(S, S), g = c.getContext('2d', { willReadFrequently: true });
  g.fillStyle = base; g.fillRect(0, 0, S, S); mottle(g, S, S, seed, o.mottle ?? 0.08, [3, 7, 17]);
  fibres(g, S, S, seed + 1, 300, o.fibre || '#ffffff', 10, 0.06);
  g.save(); g.globalAlpha = 0.06; g.strokeStyle = '#000'; for (let y = 0; y < S; y += 2) { g.beginPath(); g.moveTo(0, y); g.lineTo(S, y); g.stroke(); }
  for (let x = 0; x < S; x += 2) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, S); g.stroke(); } g.restore();
  if (o.stripes) { g.fillStyle = o.stripes; for (const y of [18, 26, 230]) g.fillRect(0, y, S, 4); }
  return toTex(c);
}
/** Embroidered valance band (帐檐) / pillow end panels. */
export function embroidery(seed = 71) {
  const W = 1024, H = 256; const c = canvas(W, H), g = c.getContext('2d', { willReadFrequently: true }); const r = rng(seed);
  g.fillStyle = '#1f2b3d'; g.fillRect(0, 0, W, H); mottle(g, W, H, seed, 0.06);
  g.fillStyle = '#b48a46'; g.fillRect(0, 10, W, 6); g.fillRect(0, H - 40, W, 5);
  // scrolling vine with peonies
  g.save(); g.strokeStyle = '#6f8a5a'; g.lineWidth = 4; g.beginPath();
  for (let x = 0; x <= W; x += 4) { const y = H * 0.48 + Math.sin(x / W * Math.PI * 6) * H * 0.16; if (x === 0) g.moveTo(x, y); else g.lineTo(x, y); } g.stroke();
  for (let k = 0; k < 6; k++) {
    const x = (k + 0.25) * W / 6, y = H * 0.48 + Math.sin((x / W) * Math.PI * 6) * H * 0.16;
    const col = ['#b8463c', '#d58a6a', '#c7a35a', '#a7414a', '#d9b48a', '#9a3a30'][k];
    for (let p = 0; p < 7; p++) { const a = p / 7 * Math.PI * 2; g.fillStyle = col; g.beginPath(); g.ellipse(x + Math.cos(a) * 14, y + Math.sin(a) * 14, 15, 9, a, 0, Math.PI * 2); g.fill(); }
    g.fillStyle = '#e8c977'; g.beginPath(); g.arc(x, y, 7, 0, Math.PI * 2); g.fill();
    for (const s of [-1, 1]) { g.fillStyle = '#5e7f4e'; g.beginPath(); g.ellipse(x + s * 34, y + 18 * s, 16, 6, s * 0.6, 0, Math.PI * 2); g.fill(); }
  }
  g.restore();
  // stitch texture
  g.save(); g.globalAlpha = 0.12; g.strokeStyle = '#000'; for (let x = 0; x < W; x += 2) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x + 3, H); g.stroke(); } g.restore();
  // fringe (bottom 34px): vertical threads
  g.clearRect(0, H - 34, W, 34); g.fillStyle = '#1f2b3d'; g.fillRect(0, H - 34, W, 34);
  for (let x = 0; x < W; x += 3) { g.fillStyle = r() < 0.5 ? '#a98245' : '#8a6a3a'; g.fillRect(x, H - 34, 2, 30 + r() * 4); }
  return toTex(c, { clamp: true });
}

/** Blue-and-white porcelain wrap (u around 0..1, v up). */
export function blueWhite(seed = 81, o = {}) {
  const W = 1024, H = 512; const c = canvas(W, H), g = c.getContext('2d', { willReadFrequently: true }); const r = rng(seed);
  g.fillStyle = '#eef0ec'; g.fillRect(0, 0, W, H);
  mottle(g, W, H, seed, 0.03);
  const cobalt = (a) => `rgba(32,52,118,${a})`;
  g.strokeStyle = cobalt(0.85); g.lineWidth = 3;
  for (const y of [H * 0.06, H * 0.1, H * 0.86, H * 0.9]) { g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke(); }
  // lotus scroll band
  g.save(); g.lineWidth = 3.5; g.strokeStyle = cobalt(0.8); g.beginPath();
  for (let x = 0; x <= W; x += 4) { const y = H * 0.48 + Math.sin(x / W * Math.PI * 2 * (o.waves || 5)) * H * 0.14; if (x === 0) g.moveTo(x, y); else g.lineTo(x, y); } g.stroke();
  const n = (o.waves || 5) * 2;
  for (let k = 0; k < n; k++) {
    const x = (k + 0.25) * W / n; const y = H * 0.48 + Math.sin(x / W * Math.PI * 2 * (o.waves || 5)) * H * 0.14 + (k % 2 ? 40 : -40);
    g.save(); g.filter = 'blur(1.2px)';
    for (let p = 0; p < 6; p++) { const a = -Math.PI / 2 + (p - 2.5) * 0.42; g.fillStyle = cobalt(0.35 + r() * 0.3); g.beginPath(); g.ellipse(x + Math.cos(a) * 16, y + Math.sin(a) * 16, 15, 7, a, 0, Math.PI * 2); g.fill(); }
    g.restore();
    g.strokeStyle = cobalt(0.9); g.lineWidth = 1.6; g.beginPath(); g.arc(x, y, 9, 0, Math.PI * 2); g.stroke();
    g.fillStyle = cobalt(0.5); g.beginPath(); g.ellipse(x + 30, y + 10, 18, 6, 0.5, 0, Math.PI * 2); g.fill();
  }
  g.restore();
  // lappets (蕉叶) at the neck
  for (let k = 0; k < 16; k++) { const x = k * W / 16; g.fillStyle = cobalt(0.55); g.beginPath(); g.moveTo(x + 6, H * 0.84); g.quadraticCurveTo(x + W / 32, H * 0.66, x + W / 16 - 6, H * 0.84); g.fill(); }
  for (let k = 0; k < 16; k++) { const x = k * W / 16; g.strokeStyle = cobalt(0.6); g.lineWidth = 2; g.beginPath(); g.moveTo(x + 4, H * 0.12); g.quadraticCurveTo(x + W / 32, H * 0.25, x + W / 16 - 4, H * 0.12); g.stroke(); }
  return toTex(c);
}

/** Generic sRGB colour → THREE.Color helper. */
export const col = (hex) => new THREE.Color(hex);

/** Lantern silk: ivory silk with an ink orchid / bamboo sprig (backlit at night -> silhouette). */
export function lanternSilk(seed = 91) {
  const W = 512, H = 512; const c = canvas(W, H), g = c.getContext('2d', { willReadFrequently: true }); const r = rng(seed);
  g.fillStyle = '#efe4c8'; g.fillRect(0, 0, W, H); mottle(g, W, H, seed, 0.06); fibres(g, W, H, seed + 1, 400, '#c9b88f', 14, 0.06);
  // orchid leaves sweeping from the lower left + two blooms
  g.save(); g.strokeStyle = 'rgba(40,38,32,0.75)'; g.lineCap = 'round';
  for (let i = 0; i < 7; i++) {
    const x0 = W * (0.2 + r() * 0.12), y0 = H * 0.92; const a = -Math.PI / 2 + (r() - 0.3) * 1.4; const L = H * (0.45 + r() * 0.35);
    g.lineWidth = 2 + r() * 3; g.beginPath(); g.moveTo(x0, y0);
    g.quadraticCurveTo(x0 + Math.cos(a) * L * 0.6, y0 + Math.sin(a) * L * 0.6, x0 + Math.cos(a + 0.6) * L, y0 + Math.sin(a + 0.6) * L * 0.8); g.stroke();
  }
  g.restore();
  for (const [bx, by] of [[W * 0.55, H * 0.45], [W * 0.66, H * 0.36]]) for (let p = 0; p < 5; p++) {
    const a = p / 5 * Math.PI * 2 + 0.3; g.fillStyle = 'rgba(60,56,48,0.55)';
    g.beginPath(); g.ellipse(bx + Math.cos(a) * 9, by + Math.sin(a) * 9, 11, 4, a, 0, Math.PI * 2); g.fill();
  }
  // a short poem column
  g.fillStyle = 'rgba(30,28,24,0.7)'; g.font = `26px ${XING}`; g.textAlign = 'center';
  [...'幽蘭在空谷'].forEach((ch, k) => g.fillText(ch, W * 0.84, H * 0.16 + k * 30));
  seal(g, '雨', W * 0.84, H * 0.16 + 5 * 30 + 6, 22, 'white', r);
  return toTex(c, { clamp: true });
}
/** Aged bronze mirror face: polished golden bronze with tarnish blooms and a darker rim. */
export function mirrorFace(seed = 95) {
  const S = 256; const c = canvas(S, S), g = c.getContext('2d', { willReadFrequently: true }); const r = rng(seed);
  const grd = g.createRadialGradient(S * 0.45, S * 0.42, 0, S / 2, S / 2, S * 0.5);
  grd.addColorStop(0, '#d6c08e'); grd.addColorStop(0.7, '#b39a68'); grd.addColorStop(1, '#6e5a3a');
  g.fillStyle = grd; g.fillRect(0, 0, S, S);
  mottle(g, S, S, seed, 0.14);
  for (let i = 0; i < 40; i++) { const x = r() * S, y = r() * S, rr = 3 + r() * 16; const gg = g.createRadialGradient(x, y, 0, x, y, rr); gg.addColorStop(0, `rgba(${70 + r() * 30},${60 + r() * 20},${40},${0.25 + r() * 0.3})`); gg.addColorStop(1, 'rgba(70,60,40,0)'); g.fillStyle = gg; g.fillRect(x - rr, y - rr, rr * 2, rr * 2); }
  for (let i = 0; i < 18; i++) { const a = r() * Math.PI * 2, d = S * (0.42 + r() * 0.07); g.fillStyle = `rgba(70,110,90,${0.25 + r() * 0.3})`; g.beginPath(); g.arc(S / 2 + Math.cos(a) * d, S / 2 + Math.sin(a) * d, 1 + r() * 4, 0, Math.PI * 2); g.fill(); }
  return toTex(c, { clamp: true });
}

// ----------------------------------------------------------------------------- gauze 纱 for the bed curtains
/**
 * Plain-woven silk gauze, one tile = 4 cm (repeat 25 per metre of UV). Returns { map (sRGB colour), alpha (linear,
 * thread coverage: holes 0, threads 1; mipmaps average to ~0.8) }. Warp ivory, weft a faint celadon (shot silk),
 * irregular thread thickness, slubs and weft-density bars as in hand-woven silk.
 */
export function gauzeWeave(seed = 131) {
  const S = 512, N = 96, pitch = S / N; const r = rng(seed);
  const ca = canvas(S, S), ga = ca.getContext('2d', { willReadFrequently: true });
  const cc = canvas(S, S), gc = cc.getContext('2d', { willReadFrequently: true });
  ga.fillStyle = '#000'; ga.fillRect(0, 0, S, S);
  gc.fillStyle = '#e4dfcd'; gc.fillRect(0, 0, S, S);
  ga.globalCompositeOperation = 'lighten';
  // coverage stays even (alpha-to-coverage turns any coverage noise into visible streaks); the life of the weave
  // (slubs, thicker threads, warp/weft tint) goes into the colour map
  const thread = (horiz, i) => {
    const c = (i + 0.5) * pitch + (r() - 0.5) * 0.4;
    const w = pitch * (0.53 + r() * 0.04);
    const tone = 0.93 + r() * 0.1, slubby = r() < 0.08;
    const col = horiz ? [220, 224, 204] : [236, 228, 206];
    ga.fillStyle = '#fff';
    if (horiz) ga.fillRect(0, c - w / 2, S, w); else ga.fillRect(c - w / 2, 0, w, S);
    const seg = 8;
    for (let k = 0; k < seg; k++) {
      const a0 = (k / seg) * S, a1 = ((k + 1) / seg) * S + 1, t = tone * (slubby && r() < 0.5 ? 1.06 : 0.97 + r() * 0.05);
      gc.fillStyle = `rgb(${(col[0] * t) | 0},${(col[1] * t) | 0},${(col[2] * t) | 0})`;
      const ww = w * (slubby ? 1.5 : 1);
      if (horiz) gc.fillRect(a0, c - ww / 2, a1 - a0, ww); else gc.fillRect(c - ww / 2, a0, ww, a1 - a0);
    }
  };
  for (let i = 0; i < N; i++) thread(false, i);
  for (let i = 0; i < N; i++) thread(true, i);
  mottle(gc, S, S, seed + 3, 0.05, [3, 7]);
  const alpha = toTex(ca, { srgb: false, aniso: 16 });
  const map = toTex(cc, { aniso: 16 });
  for (const t of [alpha, map]) t.repeat.set(25, 25);
  return { map, alpha };
}

// ----------------------------------------------------------------------------- open thread-bound book
/**
 * A spread of a Ming woodblock-printed book (宋體 type, 版框, 界欄, 版心 with 魚尾), with a reader's red 圈點.
 * 1024 x 768 px for two pages of ~0.17 x 0.255 m; u 0..0.5 = left page, 0.5..1 = right page.
 */
export function openBookSpread(seed = 141) {
  const W = 1024, H = 768; const c = canvas(W, H), g = c.getContext('2d', { willReadFrequently: true }); const r = rng(seed);
  g.fillStyle = '#e2d6b8'; g.fillRect(0, 0, W, H);
  mottle(g, W, H, seed, 0.1); fibres(g, W, H, seed + 1, 700, '#a89068', 16, 0.06);
  speckle(g, W, H, seed + 2, 60, '#8a6a40', 2.2, 0.12);           // foxing
  const SONG = '"STSong","SimSun","Songti TC",serif';
  const text = '壬戌之秋七月既望蘇子與客泛舟遊於赤壁之下清風徐來水波不興舉酒屬客誦明月之詩歌窈窕之章少焉月出於東山之上徘徊於斗牛之間白露橫江水光接天縱一葦之所如凌萬頃之茫然浩浩乎如馮虛御風而不知其所止飄飄乎如遺世獨立羽化而登仙於是飲酒樂甚扣舷而歌之歌曰桂棹兮蘭槳擊空明兮泝流光渺渺兮予懷望美人兮天一方客有吹洞簫者倚歌而和之其聲嗚嗚然如怨如慕如泣如訴餘音嫋嫋不絕如縷舞幽壑之潛蛟泣孤舟之嫠婦';
  const chars = [...text]; let k = 0;
  const page = (x0, right) => {
    const mx = 46, top = 70, bot = 64; const fx = right ? x0 + 8 : x0 + mx, fw = 512 - mx - 8, fy = top, fh = H - top - bot;
    g.strokeStyle = 'rgba(28,24,20,0.85)'; g.lineWidth = 3.2; g.strokeRect(fx, fy, fw, fh);           // 版框 (outer, heavy)
    g.lineWidth = 1; g.strokeRect(fx + 5, fy + 5, fw - 10, fh - 10);                              // inner line (雙邊)
    const cols = 9, cw = (fw - 10) / cols;
    g.strokeStyle = 'rgba(30,26,22,0.55)'; g.lineWidth = 0.9;
    for (let i = 1; i < cols; i++) { const x = fx + 5 + i * cw; g.beginPath(); g.moveTo(x, fy + 5); g.lineTo(x + (r() - 0.5), fy + fh - 5); g.stroke(); }
    const rows = 18, rh = (fh - 10) / rows;
    g.fillStyle = '#1d1915'; g.font = `${Math.round(rh * 0.86)}px ${SONG}`; g.textAlign = 'center'; g.textBaseline = 'middle';
    for (let ci = cols - 1; ci >= 0; ci--) {
      const x = fx + 5 + (ci + 0.5) * cw;
      for (let ri = 0; ri < rows; ri++) {
        const ch = chars[k++ % chars.length]; const y = fy + 5 + (ri + 0.5) * rh;
        g.globalAlpha = 0.78 + r() * 0.22;                                                         // uneven inking of the block
        g.fillText(ch, x + (r() - 0.5) * 0.8, y);
        if (r() < 0.06) { g.save(); g.globalAlpha = 0.75; g.strokeStyle = '#a8261c'; g.lineWidth = 1.6; g.beginPath(); g.arc(x + cw * 0.4, y + rh * 0.32, 3.2, 0, Math.PI * 2); g.stroke(); g.restore(); }  // 圈點
      }
    }
    g.globalAlpha = 1;
    // block wear: a few broken border segments and pale patches
    g.save(); g.globalCompositeOperation = 'destination-out'; for (let i = 0; i < 14; i++) { g.globalAlpha = 0.25 + r() * 0.3; g.fillRect(fx + r() * fw, fy + r() * fh, 2 + r() * 10, 2 + r() * 3); } g.restore();
    g.globalCompositeOperation = 'source-over';
    g.fillStyle = '#e2d6b8';
    return { fx, fw };
  };
  page(0, false); page(512, true);
  // 版心 halves at the fold: fish tails + title strip
  for (const [x, s] of [[512 - 8, -1], [512 + 8, 1]]) {
    g.fillStyle = 'rgba(28,24,20,0.85)';
    g.beginPath(); g.moveTo(x, 150); g.lineTo(x + s * 22, 150); g.lineTo(x + s * 22, 168); g.lineTo(x + s * 11, 160); g.lineTo(x, 168); g.closePath(); g.fill();
  }
  g.save(); g.fillStyle = 'rgba(30,26,22,0.8)'; g.font = `20px ${SONG}`; g.textAlign = 'center';
  [...'東坡集卷一'].forEach((ch, i) => g.fillText(ch, 512 + 14, 200 + i * 24)); g.restore();
  // gutter shading and finger-soiled lower outer corners
  const gut = g.createLinearGradient(512 - 60, 0, 512 + 60, 0); gut.addColorStop(0, 'rgba(90,70,40,0)'); gut.addColorStop(0.5, 'rgba(90,70,40,0.22)'); gut.addColorStop(1, 'rgba(90,70,40,0)');
  g.fillStyle = gut; g.fillRect(452, 0, 120, H);
  for (const x of [30, W - 30]) { const gr = g.createRadialGradient(x, H - 40, 0, x, H - 40, 110); gr.addColorStop(0, 'rgba(110,84,50,0.2)'); gr.addColorStop(1, 'rgba(110,84,50,0)'); g.fillStyle = gr; g.fillRect(x - 110, H - 150, 220, 150); }
  return toTex(c, { clamp: true, aniso: 16 });
}

// ----------------------------------------------------------------------------- carved bamboo brush pot (竹刻笔筒)
/** Wrap-around map for a 嘉定-style carved bamboo brush pot: aged honey-brown skin with vertical fibres, a landscape
 *  in low relief (pine on a rock, a scholar, distant peaks, cloud bands) cut into the darker fibrous flesh, with
 *  light catching the raised rims, an incised poem column, and hand-polish on the upper rim. u around, v up. */
export function bambooCarving(seed = 61) {
  const W = 1024, H = 400; const c = canvas(W, H), g = c.getContext('2d', { willReadFrequently: true }); const r = rng(seed);
  const grd = g.createLinearGradient(0, 0, 0, H);
  grd.addColorStop(0, '#8a5a2e'); grd.addColorStop(0.18, '#a2703c'); grd.addColorStop(1, '#93622f');
  g.fillStyle = grd; g.fillRect(0, 0, W, H);
  mottle(g, W, H, seed, 0.14);
  // vertical fibres of the skin
  for (let i = 0; i < 1400; i++) { const x = r() * W, y = r() * H, L = 20 + r() * 90; g.strokeStyle = r() < 0.5 ? 'rgba(70,40,18,0.12)' : 'rgba(210,160,100,0.1)'; g.lineWidth = 0.6 + r(); g.beginPath(); g.moveTo(x, y); g.lineTo(x + (r() - 0.5) * 2, y + L); g.stroke(); }
  // relief: a recess is cut (darker, fibrous) and its upper-left rims catch light; the raised motif stays skin-coloured
  const relief = (path, depth = 1) => {
    // r5 (audit detail#20, vector-looking carving): shallower, softer-edged recesses, gentler rims
    g.save(); g.filter = 'blur(1.2px)'; g.fillStyle = `rgba(58,32,14,${0.32 * depth})`; path(); g.fill(); g.filter = 'none';
    g.clip(); for (let i = 0; i < 160; i++) { const x = r() * W, y = r() * H; g.strokeStyle = 'rgba(30,16,6,0.25)'; g.lineWidth = 0.7; g.beginPath(); g.moveTo(x, y); g.lineTo(x, y + 6 + r() * 20); g.stroke(); }
    g.restore();
    g.save(); g.filter = 'blur(0.8px)'; g.strokeStyle = 'rgba(232,190,130,0.36)'; g.lineWidth = 1.6; g.translate(-1.2, -1.2); path(); g.stroke(); g.restore();
    g.save(); g.filter = 'blur(0.8px)'; g.strokeStyle = 'rgba(30,14,4,0.42)'; g.lineWidth = 1.2; g.translate(1.0, 1.0); path(); g.stroke(); g.restore();
  };
  // ground band: the whole field below a wavering horizon is cut back except the motifs, so motifs read raised
  const peaks = () => { g.beginPath(); g.moveTo(0, H * 0.5); for (let x = 0; x <= W; x += 6) g.lineTo(x, H * (0.42 - 0.16 * Math.max(0, Math.sin(x * 0.011 + 1.2)) * (0.6 + 0.4 * Math.sin(x * 0.031)) - 0.05 * Math.sin(x * 0.07))); g.lineTo(W, H * 0.5); g.closePath(); };
  relief(peaks, 0.5);
  // rock with a pine (trunk, crooked boughs, needle clusters)
  const rock = () => { g.beginPath(); g.moveTo(150, H * 0.92); g.bezierCurveTo(160, H * 0.62, 240, H * 0.55, 300, H * 0.6); g.bezierCurveTo(350, H * 0.66, 370, H * 0.8, 380, H * 0.92); g.closePath(); };
  relief(rock, 1);
  const trunk = () => { g.beginPath(); g.moveTo(250, H * 0.62); g.bezierCurveTo(240, H * 0.4, 290, H * 0.3, 270, H * 0.12); g.lineTo(282, H * 0.12); g.bezierCurveTo(305, H * 0.3, 258, H * 0.42, 268, H * 0.62); g.closePath(); };
  relief(trunk, 1.2);
  for (const [x, y, s] of [[275, H * 0.14, 1], [235, H * 0.24, 0.8], [320, H * 0.26, 0.9], [210, H * 0.36, 0.7]]) {
    relief(() => { g.beginPath(); g.ellipse(x, y, 46 * s, 14 * s, (r() - 0.5) * 0.3, 0, Math.PI * 2); }, 1);
    g.save(); g.strokeStyle = 'rgba(40,20,8,0.5)'; g.lineWidth = 1; for (let k = 0; k < 18; k++) { const a = r() * Math.PI; g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.cos(a) * 40 * s, y - Math.sin(a) * 11 * s); g.stroke(); } g.restore();
  }
  // seated scholar under the pine
  relief(() => { g.beginPath(); g.ellipse(410, H * 0.66, 16, 26, 0, 0, Math.PI * 2); g.moveTo(420, H * 0.56); g.arc(410, H * 0.55, 9, 0, Math.PI * 2); }, 1.1);
  // cloud bands and a moon
  for (const [x, y] of [[560, H * 0.22], [760, H * 0.3], [930, H * 0.18]]) relief(() => { g.beginPath(); for (let k = 0; k < 4; k++) g.ellipse(x + k * 22, y + Math.sin(k) * 5, 22, 9, 0, 0, Math.PI * 2); }, 0.8);
  relief(() => { g.beginPath(); g.arc(700, H * 0.14, 16, 0, Math.PI * 2); }, 0.9);
  // incised poem column + a small square seal
  g.save(); g.fillStyle = 'rgba(45,24,10,0.75)'; g.font = `22px ${KAI}`; g.textAlign = 'center'; g.textBaseline = 'middle';
  [...'松下問童子言師採藥去'].forEach((ch, i) => g.fillText(ch, 860, 70 + i * 26)); g.restore();
  g.save(); g.strokeStyle = 'rgba(45,24,10,0.75)'; g.lineWidth = 2; g.strokeRect(850, 70 + 10 * 26 + 6, 20, 20); g.restore();
  // hand-polished, darker patina toward the rim and the base
  const pol = g.createLinearGradient(0, 0, 0, H); pol.addColorStop(0, 'rgba(50,25,8,0.35)'); pol.addColorStop(0.12, 'rgba(50,25,8,0)'); pol.addColorStop(0.9, 'rgba(50,25,8,0)'); pol.addColorStop(1, 'rgba(40,20,6,0.4)');
  g.fillStyle = pol; g.fillRect(0, 0, W, H);
  return toTex(c, { aniso: 8 });
}

// ----------------------------------------------------------------------------- r3b: 毡 felt and practice sheets
/**
 * Writing felt (毡) under the paper, 0.80 x 0.50 m (u along the 0.80 m side). Wool felt: no weave, matted fibres,
 * mottled; years of writing have bled through the paper into it: ghost columns of characters, old ink pools where
 * the brush was squeezed, wipe marks, a darker handled rim. Texture u 0..1 / v 0..1 over the whole felt.
 */
export function feltTex(seed = 151) {
  const W = 1024, H = 640;
  const c = canvas(W, H), g = c.getContext('2d', { willReadFrequently: true }); const r = rng(seed);
  g.fillStyle = '#6e6962'; g.fillRect(0, 0, W, H);
  mottle(g, W, H, seed, 0.16, [3, 7, 17, 41]);
  fibres(g, W, H, seed + 1, 7000, '#77716a', 9, 0.13);
  fibres(g, W, H, seed + 2, 5000, '#2a2724', 10, 0.14);
  // ghost characters bled through earlier sheets (blurred, faint), in loose columns over the writing area
  g.save(); g.textAlign = 'center'; g.textBaseline = 'middle';
  const ghosts = '春江花月夜聽雨閒窗下山水清音蘭亭序永和九年歲在癸丑暮春之初會于會稽山陰';
  let k = 0;
  for (let ci = 0; ci < 8; ci++) {
    const x = W * 0.16 + ci * W * 0.09 + (r() - 0.5) * 18;
    for (let ri = 0; ri < 5; ri++, k++) {
      if (r() < 0.35) continue;
      const sz = 56 + r() * 26, y = H * 0.17 + ri * H * 0.15 + (r() - 0.5) * 12;
      g.globalAlpha = 0.16 + 0.22 * r(); g.filter = 'blur(' + (2 + 2.5 * r()).toFixed(1) + 'px)';
      g.font = sz + 'px ' + XING; g.fillStyle = '#100e0c';
      g.fillText(ghosts[k % ghosts.length], x, y);
    }
  }
  g.filter = 'none'; g.restore();
  // old ink pools / squeezed-brush blots and dry wipe streaks (more toward the inkstone end, u small)
  g.save();
  for (let i = 0; i < 14; i++) {
    const x = W * (r() < 0.6 ? 0.04 + 0.25 * r() : r()), y = H * (0.1 + 0.8 * r()), R = 6 + 26 * r() ** 2;
    const gr = g.createRadialGradient(x, y, 0, x, y, R);
    const a = 0.25 + 0.45 * r();
    gr.addColorStop(0, 'rgba(14,12,11,' + a + ')'); gr.addColorStop(0.6, 'rgba(14,12,11,' + a * 0.75 + ')'); gr.addColorStop(1, 'rgba(14,12,11,0)');
    g.fillStyle = gr; g.beginPath(); g.ellipse(x, y, R * (0.8 + 0.5 * r()), R * (0.6 + 0.5 * r()), r() * 3, 0, 7); g.fill();
  }
  g.lineCap = 'round';
  for (let i = 0; i < 9; i++) {
    const x = W * (0.03 + 0.2 * r()), y = H * (0.15 + 0.7 * r()), a = (r() - 0.5) * 1.2, L = 40 + 70 * r();
    for (let s = 0; s < 6; s++) {
      g.globalAlpha = 0.05 + 0.06 * r(); g.strokeStyle = '#121010'; g.lineWidth = 3 + 9 * r();
      const o = (r() - 0.5) * 10;
      g.beginPath(); g.moveTo(x + o, y + o * 0.4); g.lineTo(x + Math.cos(a) * L + o, y + Math.sin(a) * L + o * 0.4); g.stroke();
    }
  }
  g.restore();
  speckle(g, W, H, seed + 5, 120, '#141210', 2.4, 0.5);
  // rim: handled, darker
  const grd = g.createRadialGradient(W / 2, H / 2, H * 0.32, W / 2, H / 2, W * 0.58);
  grd.addColorStop(0, 'rgba(0,0,0,0)'); grd.addColorStop(1, 'rgba(20,18,16,0.32)');
  g.fillStyle = grd; g.fillRect(0, 0, W, H);
  return toTex(c, { clamp: true });
}

/**
 * Two practice sheets (習字) in one atlas, each 0.34 x 0.46 m: A (u 0..0.5) large practice of 「聽」「雨」 with two
 * characters ringed in cinnabar and one struck through; B (u 0.5..1) a smaller draft of the poem's first lines with
 * a mistaken character blotted out and corrected beside it. Returns { tex, A: [u0,v0,u1,v1], B: [...] }.
 */
export function practiceSheets(seed = 161) {
  const SW = 1024, SH = 1385, W = SW * 2, H = SH;
  const c = canvas(W, H), g = c.getContext('2d', { willReadFrequently: true }); const r = rng(seed);
  for (let s = 0; s < 2; s++) {
    g.save(); g.translate(s * SW, 0);
    g.fillStyle = s ? '#e9e1cf' : '#ece6d8'; g.fillRect(0, 0, SW, SH);
    mottle(g, SW, SH, seed + s * 7, 0.12);
    fibres(g, SW, SH, seed + 1 + s, 1500, '#b5aa92', 24, 0.1);
    fibres(g, SW, SH, seed + 3 + s, 500, '#ffffff', 20, 0.15);
    // fold creases (sheets are folded into a grid before practice)
    g.globalAlpha = 0.08; g.strokeStyle = '#857a68'; g.lineWidth = 1.5;
    const nc = s ? 5 : 3, nr = s ? 8 : 4;
    for (let i = 1; i < nc; i++) { const x = i * SW / nc; g.beginPath(); g.moveTo(x, 0); g.lineTo(x + (r() - 0.5) * 8, SH); g.stroke(); }
    for (let j = 1; j < nr; j++) { const y = j * SH / nr; g.beginPath(); g.moveTo(0, y); g.lineTo(SW, y + (r() - 0.5) * 6); g.stroke(); }
    g.globalAlpha = 1;
    g.restore();
  }
  // A: 聽 / 雨 practice, columns right -> left
  {
    const cw = SW / 3, rh = SH / 4; let ink = 1;
    const ringed = [], struck = [];
    for (let ci = 0; ci < 3; ci++) for (let ri = 0; ri < 4; ri++) {
      if (ci === 2 && ri > 1) continue;                     // the last column stops half way
      const ch = ci === 1 ? '雨' : '聽';
      const x = SW - (ci + 0.5) * cw + (r() - 0.5) * cw * 0.1, y = (ri + 0.5) * rh + (r() - 0.5) * rh * 0.08;
      const sz = rh * (0.66 + r() * 0.16);
      inkChar(g, ch, x, y, sz, ink, r);
      if ((ci === 0 && ri === 2) || (ci === 1 && ri === 1)) ringed.push([x, y, sz]);
      if (ci === 0 && ri === 0) struck.push([x, y, sz]);
      ink -= 0.12 + r() * 0.06; if (ink < 0.4) ink = 1;
    }
    g.save();
    for (const [x, y, sz] of ringed) {   // 朱圈: a quick cinnabar ring drawn in one stroke, not quite closed
      g.strokeStyle = '#b02a1c'; g.globalAlpha = 0.8; g.lineWidth = sz * 0.03; g.lineCap = 'round';
      g.beginPath(); g.ellipse(x, y + sz * 0.02, sz * 0.6, sz * 0.62, r() * 0.5, 0.3, 0.3 + Math.PI * 1.88); g.stroke();
    }
    for (const [x, y, sz] of struck) {   // a failed one, struck through with two quick strokes
      g.strokeStyle = '#141210'; g.globalAlpha = 0.85; g.lineCap = 'round';
      g.lineWidth = sz * 0.05; g.beginPath(); g.moveTo(x - sz * 0.45, y - sz * 0.3); g.lineTo(x + sz * 0.42, y + sz * 0.36); g.stroke();
      g.lineWidth = sz * 0.035; g.beginPath(); g.moveTo(x + sz * 0.4, y - sz * 0.34); g.lineTo(x - sz * 0.36, y + sz * 0.3); g.stroke();
    }
    g.restore();
  }
  // B: draft, smaller characters
  {
    g.save(); g.translate(SW, 0);
    const text = [...'少年聽雨歌樓上紅燭昏羅帳壯年聽雨客舟中江闊雲低斷雁叫西風'];
    const cw = SW / 5, rh = SH / 8; let k = 0, ink = 1;
    for (let ci = 0; ci < 5 && k < text.length; ci++) {
      for (let ri = 0; ri < 7 && k < text.length; ri++, k++) {
        const x = SW - (ci + 0.5) * cw + Math.sin(ri * 0.9 + ci) * cw * 0.05, y = rh * 0.75 + ri * rh * 1.02 + (r() - 0.5) * 10;
        const sz = rh * (0.62 + r() * 0.18);
        inkChar(g, text[k], x, y, sz, ink, r);
        if (ci === 2 && ri === 3) {   // a slip: blotted out with a heavy smear, the right character squeezed in beside
          g.save(); g.globalAlpha = 0.92; g.fillStyle = '#100e0d'; g.filter = 'blur(2px)';
          g.beginPath(); g.ellipse(x, y, sz * 0.5, sz * 0.42, 0.3, 0, 7); g.fill(); g.restore();
          inkChar(g, text[k], x + cw * 0.38, y + sz * 0.1, sz * 0.48, 0.7, r);
        }
        ink -= 0.07 + r() * 0.04; if (ink < 0.4) ink = 1;
      }
    }
    g.restore();
  }
  // handled edges, a tea ring on sheet B
  g.save();
  for (let s = 0; s < 2; s++) {
    const grd = g.createRadialGradient(s * SW + SW / 2, SH / 2, SH * 0.3, s * SW + SW / 2, SH / 2, SH * 0.62);
    grd.addColorStop(0, 'rgba(0,0,0,0)'); grd.addColorStop(1, 'rgba(120,96,60,0.12)');
    g.fillStyle = grd; g.fillRect(s * SW, 0, SW, SH);
  }
  g.strokeStyle = 'rgba(140,105,60,0.18)'; g.lineWidth = 7; g.beginPath(); g.arc(SW * 1.28, SH * 0.84, 92, 0.4, 5.9); g.stroke();
  g.restore();
  speckle(g, W, H, seed + 9, 14, '#151311', 2.6, 0.55);
  return { tex: toTex(c, { clamp: true }), A: [0, 0, 0.5, 1], B: [0.5, 0, 1, 1] };
}

// ----------------------------------------------------------------------------- 青花 画缸 (r5)
/**
 * r5 (audit detail#20: blue-and-white read as layered translucent vector shapes on a paper-white glaze): Xuande-style
 * 青花 for a lathe with `uvMode: 'unit'` (u around, v by PROFILE POINT INDEX: each profile segment gets 1/nSeg of the
 * texture height). `bands` = [[v0, v1, physHeight(m), kind]] with kind 'scroll' (缠枝莲 lotus scroll), 'petals'
 * (莲瓣 panels), 'wave' (卷草 band), 'line'. Each band is painted at a uniform px/m scale and squeezed into its v
 * range. Cobalt is a wash with darker 'heaped and piled' iron spots where it pooled, bleeding softly into a slightly
 * bluish, bubbled glaze.
 */
export function qinghua(seed = 83, o = {}) {
  const W = 2048, H = 1024, circ = o.circ ?? 1.26; const pxm = W / circ;
  const c = canvas(W, H), g = c.getContext('2d', { willReadFrequently: true }); const r = rng(seed);
  g.fillStyle = '#e4ebec'; g.fillRect(0, 0, W, H);
  mottle(g, W, H, seed, 0.03);
  const L = canvas(W, H), q = L.getContext('2d', { willReadFrequently: true });
  const cob = (a) => `rgba(24,40,108,${a})`;
  const wrap = (fn) => { for (const dx of [-W, 0, W]) { q.save(); q.translate(dx, 0); fn(); q.restore(); } };
  const bandCanvas = (hm) => { const b = canvas(W, Math.max(8, Math.round(hm * pxm))); return b; };
  const place = (b, v0, v1) => q.drawImage(b, 0, 0, b.width, b.height, 0, H * (1 - v1), W, H * (v1 - v0));
  const leaf = (p, x, y, ang, len, wid, a) => {
    p.save(); p.translate(x, y); p.rotate(ang);
    p.beginPath(); p.moveTo(0, 0); p.quadraticCurveTo(len * 0.45, -wid, len, -wid * 0.15); p.quadraticCurveTo(len * 0.55, wid * 0.55, 0, 0);
    p.fillStyle = cob(a); p.fill(); p.strokeStyle = cob(0.92); p.lineWidth = 2.2; p.stroke();
    p.beginPath(); p.moveTo(len * 0.05, 0); p.quadraticCurveTo(len * 0.5, -wid * 0.3, len * 0.9, -wid * 0.15); p.lineWidth = 1.2; p.stroke();
    p.restore();
  };
  const lotus = (p, x, y, s) => {
    // pod + three tiers of pointed petals, wash fill, darker outline, a few hatching strokes
    for (let tier = 0; tier < 3; tier++) {
      const n = 7 - tier * 2, R = s * (1 - tier * 0.22);
      for (let k = 0; k < n; k++) {
        const a = -Math.PI / 2 + (k - (n - 1) / 2) * (0.42 + tier * 0.08);
        p.save(); p.translate(x, y + tier * s * 0.08); p.rotate(a + Math.PI / 2);
        p.beginPath(); p.moveTo(0, 0); p.quadraticCurveTo(R * 0.36, -R * 0.55, 0, -R); p.quadraticCurveTo(-R * 0.36, -R * 0.55, 0, 0);
        p.fillStyle = cob(0.32 + 0.22 * r() + tier * 0.08); p.fill(); p.strokeStyle = cob(0.95); p.lineWidth = 2.4; p.stroke();
        p.restore();
      }
    }
    p.beginPath(); p.ellipse(x, y + s * 0.05, s * 0.22, s * 0.13, 0, 0, Math.PI * 2); p.fillStyle = cob(0.85); p.fill();
  };
  for (const [v0, v1, hm, kind] of o.bands || []) {
    const b = bandCanvas(hm), p = b.getContext('2d', { willReadFrequently: true }), bh = b.height;
    p.lineCap = 'round'; p.lineJoin = 'round';
    if (kind === 'scroll') {
      const k = o.blooms ?? 5, A = bh * 0.17;
      const yAt = (x) => bh * 0.52 + A * Math.sin(x / W * Math.PI * 2 * k + 0.6);
      for (const dx of [-W, 0, W]) {
        p.strokeStyle = cob(0.92); p.lineWidth = 9; p.beginPath();
        for (let x = 0; x <= W; x += 6) { const y = yAt(x); if (x === 0) p.moveTo(x + dx, y); else p.lineTo(x + dx, y); } p.stroke();
        for (let i = 0; i < k; i++) {
          const xb = (i + 0.25) * W / k + dx + (r() - 0.5) * 30, up = i % 2 ? 1 : -1;
          const yb = yAt(xb - dx);
          // curling branch from the main stem to the blossom
          p.lineWidth = 6; p.beginPath(); p.moveTo(xb - 70, yb); p.quadraticCurveTo(xb - 20, yb + up * bh * 0.28, xb + 34, yb + up * bh * 0.2); p.stroke();
          for (let j = 0; j < 9; j++) {
            const xl = xb - 200 + j * 48 + (r() - 0.5) * 20; const yl = yAt(xl - dx);
            leaf(p, xl, yl, (j % 2 ? -1 : 1) * (0.6 + 0.6 * r()) + (r() < 0.5 ? Math.PI : 0), bh * (0.22 + 0.12 * r()), bh * (0.08 + 0.04 * r()), 0.4 + 0.3 * r());
          }
          lotus(p, xb + 34, Math.min(bh * 0.8, Math.max(bh * 0.52, yb + up * bh * 0.2)), bh * 0.32);   // blossoms open upward: keep them inside the band
          // tendril spiral
          p.lineWidth = 2; p.beginPath();
          for (let t = 0; t < 1; t += 0.02) { const ra = 22 * (1 - t), an = t * 9; const xx = xb + 140 + Math.cos(an) * ra, yy = yb - up * 30 + Math.sin(an) * ra; if (t === 0) p.moveTo(xx, yy); else p.lineTo(xx, yy); } p.stroke();
        }
      }
    } else if (kind === 'petals') {
      const n = o.petals ?? 18;
      for (let i = 0; i < n; i++) {
        const x0 = i * W / n, w = W / n;
        p.beginPath(); p.moveTo(x0 + w * 0.08, bh * 0.92); p.lineTo(x0 + w * 0.08, bh * 0.42); p.quadraticCurveTo(x0 + w * 0.5, bh * 0.0, x0 + w * 0.92, bh * 0.42); p.lineTo(x0 + w * 0.92, bh * 0.92);
        p.strokeStyle = cob(0.92); p.lineWidth = 3.2; p.stroke();
        p.beginPath(); p.moveTo(x0 + w * 0.2, bh * 0.88); p.lineTo(x0 + w * 0.2, bh * 0.5); p.quadraticCurveTo(x0 + w * 0.5, bh * 0.2, x0 + w * 0.8, bh * 0.5); p.lineTo(x0 + w * 0.8, bh * 0.88); p.closePath();
        p.fillStyle = cob(0.3 + 0.15 * r()); p.fill();
        p.beginPath(); p.arc(x0 + w * 0.5, bh * 0.56, w * 0.07, 0, Math.PI * 2); p.fillStyle = cob(0.8); p.fill();
      }
    } else if (kind === 'wave') {
      p.strokeStyle = cob(0.9); p.lineWidth = 3.4;
      const n = o.waves ?? 14;
      for (let i = 0; i < n; i++) {
        const x0 = i * W / n, w = W / n;
        p.beginPath(); for (let t = 0; t <= 1.001; t += 0.02) { const an = t * Math.PI * 1.6, ra = bh * 0.32 * (1 - 0.6 * t); const xx = x0 + w * 0.5 + Math.cos(an + Math.PI) * ra * 1.3, yy = bh * 0.5 + Math.sin(an + Math.PI) * ra; if (t === 0) p.moveTo(xx, yy); else p.lineTo(xx, yy); } p.stroke();
        leaf(p, x0 + w * 0.15, bh * 0.62, -0.3, w * 0.35, bh * 0.14, 0.4);
      }
    }
    // band borders: double lines
    p.strokeStyle = cob(0.95); p.lineWidth = 3.2;
    for (const y of [2, 9, bh - 9, bh - 2]) { if (kind === 'line' && (y === 9 || y === bh - 9)) continue; p.beginPath(); p.moveTo(0, y); p.lineTo(W, y); p.stroke(); }
    place(b, v0, v1);
  }
  // bleed (cobalt runs a little into the glaze), then the crisp layer
  g.save(); g.filter = 'blur(2.2px)'; g.globalAlpha = 0.6; g.drawImage(L, 0, 0); g.restore();
  g.save(); g.filter = 'blur(0.7px)'; g.drawImage(L, 0, 0); g.restore();
  // heaped-and-piled: dark iron-black spots where the cobalt pooled (stroke edges, wash centres)
  const la = q.getImageData(0, 0, W, H).data;
  g.save();
  for (let i = 0; i < 9000; i++) {
    const x = (r() * W) | 0, y = (r() * H) | 0; const a = la[(y * W + x) * 4 + 3] / 255;
    if (a < 0.45 || r() > a * 0.8) continue;
    const rad = 0.8 + r() * 2.2;
    g.fillStyle = `rgba(14,18,44,${0.35 + 0.45 * r()})`; g.beginPath(); g.ellipse(x, y, rad * (1 + r()), rad, r() * 3, 0, Math.PI * 2); g.fill();
  }
  g.restore();
  // glaze: tiny bubbles (light pinpoints) and a faint orange-peel
  speckle(g, W, H, seed + 3, 2600, '#ffffff', 1.1, 0.16);
  speckle(g, W, H, seed + 4, 500, '#9fb0b8', 0.9, 0.12);
  return toTex(c, { aniso: 8 });
}
