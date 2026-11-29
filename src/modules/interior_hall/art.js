// interior_hall — procedural 2D-canvas artwork: ink-wash landscape 中堂, couplets 楹联,
// plaque 匾額 「聽雨堂」, lantern silk, woven cane, blue-and-white glaze patterns, 大理石 dream stone.
// Everything deterministic (seeded); canvases become THREE.CanvasTexture.
import * as THREE from 'three';

// Traditional characters (繁體) only. Coverage checked on this machine: STKaiti / KaiTi and LiSu carry the full
// traditional set; STXingkai and STLiti silently fall back for 聽 簾 詩 風 … so they are NOT used for text.
const FONT_KAI = '"STKaiti","KaiTi","楷体",serif';
const FONT_LI = '"LiSu","隶书","STKaiti",serif';
const TRAD_SAMPLE = '聽雨堂一簾疏添詩意半榻清風伴墨香過翠聲韻兩獨無閒雲寫於孫寶書題珍藏居士';

/** Returns null when the calligraphy fonts are already usable (no need to yield), else a promise. */
export function ensureFonts() {
  if (typeof document === 'undefined' || !document.fonts) return null;
  const fams = ['STKaiti', 'KaiTi', 'LiSu'];
  try { if (document.fonts.check(`64px "STKaiti"`, TRAD_SAMPLE) && document.fonts.check(`64px "LiSu"`, TRAD_SAMPLE)) return null; } catch (e) { /* fall through */ }
  return loadFonts(fams);
}
async function loadFonts(fams) {
  try {
    await Promise.race([
      Promise.all(fams.map((f) => document.fonts.load(`64px "${f}"`, TRAD_SAMPLE).catch(() => null))),
      new Promise((r) => setTimeout(r, 700)),
    ]);
  } catch (e) { /* system fonts usually available synchronously */ }
}

export function canvas(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }
export function tex(c, { srgb = true, aniso = 8, wrap = false } = {}) {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.anisotropy = aniso; t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter;
  if (wrap) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.needsUpdate = true;
  return t;
}

const rgba = (r, g, b, a) => `rgba(${r | 0},${g | 0},${b | 0},${a.toFixed(3)})`;
const INK = [24, 21, 19];
const ink = (a) => rgba(INK[0], INK[1], INK[2], a);
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const lerp = (a, b, t) => a + (b - a) * t;
const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

// ------------------------------------------------------------------ 1x1 utility textures (keep every material on one shader config)
const _px = {};
function pixelTex(key, r, g, b, srgb) {
  if (_px[key]) return _px[key];
  const t = new THREE.DataTexture(new Uint8Array([r, g, b, 255]), 1, 1);
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace; t.needsUpdate = true;
  return (_px[key] = t);
}
export const PX = {
  white: () => pixelTex('w', 255, 255, 255, true),      // albedo
  orm: () => pixelTex('o', 255, 255, 255, false),       // AO 1 / roughness x1 / metal x1
  normal: () => pixelTex('n', 128, 128, 255, false),    // flat tangent normal
  black: () => pixelTex('k', 0, 0, 0, true),            // no emission
  isotropic: () => pixelTex('a', 255, 128, 0, false),   // anisotropy direction +u, strength 0
};

/** Tangent-space normal map (canvas) from a height canvas (luminance of R). Canvas y runs down, v up. */
export function normalFromHeight(src, strength = 2, opts = {}) {
  // r5: same Sobel result, ~10x faster (precomputed neighbour columns / rows, no per-sample closure): the scroll's
  // 540x1152 bump was a ~0.5 s main-thread stretch on its own
  const w = src.width, h = src.height;
  const d = src.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h).data;
  const H = new Float32Array(w * h); for (let i = 0; i < w * h; i++) H[i] = d[i * 4] * (1 / 255);
  const c = canvas(w, h), g = c.getContext('2d', { willReadFrequently: true }), img = g.createImageData(w, h), o = img.data;
  const wrap = !!opts.wrap;
  const xl = new Int32Array(w), xr = new Int32Array(w);
  for (let x = 0; x < w; x++) { xl[x] = wrap ? (x - 1 + w) % w : Math.max(0, x - 1); xr[x] = wrap ? (x + 1) % w : Math.min(w - 1, x + 1); }
  for (let y = 0; y < h; y++) {
    const ru = (wrap ? (y - 1 + h) % h : Math.max(0, y - 1)) * w, r0 = y * w, rd = (wrap ? (y + 1) % h : Math.min(h - 1, y + 1)) * w;
    for (let x = 0; x < w; x++) {
      const a = xl[x], b = xr[x];
      const dx = (H[ru + b] + 2 * H[r0 + b] + H[rd + b] - H[ru + a] - 2 * H[r0 + a] - H[rd + a]) * 0.25;
      const dy = (H[rd + a] + 2 * H[rd + x] + H[rd + b] - H[ru + a] - 2 * H[ru + x] - H[ru + b]) * 0.25;
      const nx = -dx * strength, ny = dy * strength, il = 1 / Math.sqrt(nx * nx + ny * ny + 1);
      const k = (r0 + x) * 4; o[k] = (nx * il * 0.5 + 0.5) * 255; o[k + 1] = (ny * il * 0.5 + 0.5) * 255; o[k + 2] = (il * 0.5 + 0.5) * 255; o[k + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  return c;
}

// ------------------------------------------------------------------ value noise (2D, fast)
function makeVN(R) {
  const N = 256, perm = new Uint8Array(512), val = new Float32Array(256);
  for (let i = 0; i < N; i++) { perm[i] = i; val[i] = R(); }
  for (let i = N - 1; i > 0; i--) { const j = Math.floor(R() * (i + 1)); const t = perm[i]; perm[i] = perm[j]; perm[j] = t; }
  for (let i = 0; i < 256; i++) perm[256 + i] = perm[i];
  const h = (x, y) => val[perm[(perm[x & 255] + y) & 255]];
  const vn = (x, y) => {
    const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
    const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
    return lerp(lerp(h(xi, yi), h(xi + 1, yi), u), lerp(h(xi, yi + 1), h(xi + 1, yi + 1), u), v);
  };
  vn.fbm = (x, y, o = 4) => { let s = 0, a = 0.5, f = 1, n = 0; for (let i = 0; i < o; i++) { s += a * vn(x * f, y * f); n += a; a *= 0.5; f *= 2.03; } return s / n; };
  return vn;
}

// ------------------------------------------------------------------ brush primitives
/** Variable-width stroke through pts ([x,y]) — filled quads; w(t) width, a(t) alpha.
 *  Constant-alpha strokes are batched: one path + one fill per bristle (quads all wind clockwise,
 *  so the nonzero rule never punches holes where they overlap). */
function stroke(g, pts, w, col, a, dry = 0, R = Math.random) {
  if (pts.length < 2) return;
  const n = pts.length;
  const wf = typeof w === 'function' ? w : () => w;
  const constA = typeof a !== 'function';
  const af = constA ? () => a : a;
  const bristles = dry > 0 ? 3 + Math.floor(dry * 4) : 1;
  for (let b = 0; b < bristles; b++) {
    const off = bristles === 1 ? 0 : (b / (bristles - 1) - 0.5);
    const ba = bristles === 1 ? 1 : 0.55 + 0.6 * R();
    const gapP = dry * (0.15 + 0.5 * R());
    if (constA) { g.fillStyle = col(a * ba); g.beginPath(); }
    for (let i = 0; i < n - 1; i++) {
      const t0 = i / (n - 1), t1 = (i + 1) / (n - 1);
      if (dry > 0 && R() < gapP * (0.3 + t1)) continue;
      const x0 = pts[i][0], y0 = pts[i][1], x1 = pts[i + 1][0], y1 = pts[i + 1][1];
      let dx = x1 - x0, dy = y1 - y0; const l = Math.hypot(dx, dy) || 1; dx /= l; dy /= l;
      const w0 = wf(t0), w1 = wf(t1);
      const nx = -dy, ny = dx;
      const bw0 = bristles === 1 ? w0 / 2 : w0 / (bristles * 0.9), bw1 = bristles === 1 ? w1 / 2 : w1 / (bristles * 0.9);
      const o0 = off * w0, o1 = off * w1;
      if (!constA) { g.fillStyle = col(af((t0 + t1) / 2) * ba); g.beginPath(); }
      g.moveTo(x0 + nx * (o0 - bw0), y0 + ny * (o0 - bw0));
      g.lineTo(x1 + nx * (o1 - bw1), y1 + ny * (o1 - bw1));
      g.lineTo(x1 + nx * (o1 + bw1), y1 + ny * (o1 + bw1));
      g.lineTo(x0 + nx * (o0 + bw0), y0 + ny * (o0 + bw0));
      g.closePath();
      if (bristles === 1 && w1 > 1.6) { g.moveTo(x1 + bw1, y1); g.arc(x1, y1, bw1, 0, Math.PI * 2); }
      if (!constA) g.fill();
    }
    if (constA) g.fill();
  }
}
/** A wandering path from p along direction d (radians), length L, curvature noise. */
function wander(R, x, y, ang, L, step = 3, curl = 0.25, gravity = 0) {
  const pts = [[x, y]]; let a = ang;
  const n = Math.max(2, Math.ceil(L / step));
  for (let i = 0; i < n; i++) {
    a += (R() - 0.5) * curl;
    if (gravity) a = a + (Math.PI / 2 - a) * gravity;
    x += Math.cos(a) * step; y += Math.sin(a) * step; pts.push([x, y]);
  }
  return pts;
}
function dot(g, x, y, r, col) { g.fillStyle = col; g.beginPath(); g.ellipse(x, y, r, r * (0.6 + 0.4 * Math.random()), Math.random() * 3, 0, Math.PI * 2); g.fill(); }

// ------------------------------------------------------------------ brush calligraphy 書法
/**
 * One character written with a brush (not typeset): a Kai/Li glyph is (1) tilted/skewed by hand, (2) blurred
 * and re-thresholded with a noise-varying level so strokes swell and thin with brush pressure, (3) displaced by
 * a smooth wander field + fine fibre roughness at the edges, (4) mottled in ink density, with one dry-brush
 * 飛白 zone of streaks along the stroke direction, (5) darker where ink pools at the stroke edges and (6) bled
 * faintly into the paper. Returns { c (canvas, ink colour with alpha), S (canvas size) }.
 */
export function brushGlyph(ch, font, px, R, o = {}) {
  let t0 = performance.now();
  const pad = Math.ceil(px * 0.22), S = Math.ceil(px + 2 * pad);
  const c = canvas(S, S), g = c.getContext('2d', { willReadFrequently: true });
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.font = `${px}px ${font}`;
  g.save(); g.translate(S / 2 + (R() - 0.5) * px * 0.02, S / 2 + px * (o.baseline ?? 0.03));
  g.rotate((R() - 0.5) * (o.rot ?? 0.06)); g.transform(1, 0, (R() - 0.5) * (o.skew ?? 0.1), 1, 0, 0);
  g.scale(1 + (R() - 0.5) * 0.07, 1 + (R() - 0.5) * 0.05);
  const blurPx = Math.max(0.5, px * (o.press ?? 0.02));
  g.filter = `blur(${blurPx.toFixed(2)}px)`;
  g.fillStyle = '#fff'; g.fillText(ch, 0, 0);
  g.restore(); g.filter = 'none';
  const src = g.getImageData(0, 0, S, S).data;
  _pt('bg.raster', t0); t0 = performance.now();
  const A = new Float32Array(S * S); for (let i = 0; i < S * S; i++) A[i] = src[i * 4 + 3] / 255;
  const vn = makeVN(R);
  const out = g.createImageData(S, S), od = out.data;
  const ox = R() * 50, oy = R() * 50;
  const wob = px * (o.wobble ?? 0.011), edge = px * (o.rough ?? 0.0045), reach = Math.ceil(wob + edge + 1);
  const f1 = 2.6 / px, f2 = 26 / px;
  // one dry-brush zone per glyph, streaks run along a mostly horizontal or vertical stroke direction
  const dang = (R() < 0.55 ? 0 : Math.PI / 2) + (R() - 0.5) * 0.7, dc = Math.cos(dang), ds = Math.sin(dang);
  const dryX = S * (0.3 + 0.4 * R()), dryY = S * (0.3 + 0.4 * R()), dryR = px * (0.18 + 0.2 * R()), dryK = o.dry ?? 0.7;
  const ink = o.ink || INK, pv = o.pressVar ?? 0.34;
  const samp = (x, y) => {
    if (x < 0 || y < 0 || x >= S - 1 || y >= S - 1) return 0;
    const xi = x | 0, yi = y | 0, fx = x - xi, fy = y - yi, k = yi * S + xi;
    return (A[k] * (1 - fx) + A[k + 1] * fx) * (1 - fy) + (A[k + S] * (1 - fx) + A[k + S + 1] * fx) * fy;
  };
  const near = (x, y) => A[y * S + x] > 0.004 || samp(x - reach, y) > 0.004 || samp(x + reach, y) > 0.004 || samp(x, y - reach) > 0.004 || samp(x, y + reach) > 0.004;
  for (let y = 1; y < S - 1; y++) for (let x = 1; x < S - 1; x++) {
    if (!near(x, y)) continue;
    const dx = (vn(x * f1 + ox, y * f1) - 0.5) * 2 * wob + (vn(x * f2 + 7, y * f2 + oy) - 0.5) * 2 * edge;
    const dy = (vn(x * f1 + 13, y * f1 + oy) - 0.5) * 2 * wob + (vn(x * f2 + oy, y * f2 + 3) - 0.5) * 2 * edge;
    const a = samp(x + dx, y + dy);
    if (a < 0.03) continue;
    const th = 0.5 + (vn(x * f1 * 0.8 + 31, y * f1 * 0.8 + 17) - 0.5) * 2 * pv * 0.5;
    let m = sstep(th - 0.1, th + 0.1, a);
    if (m <= 0.002) continue;
    const u = x * dc + y * ds, v = -x * ds + y * dc;
    const dr = Math.exp(-((x - dryX) * (x - dryX) + (y - dryY) * (y - dryY)) / (dryR * dryR));
    if (dr > 0.02) m *= 1 - dryK * dr * sstep(0.42, 0.62, vn(u * (0.9 / px) * 4 + 3, v * (70 / px) + 9));
    const dens = 0.84 + 0.16 * vn(x * f2 * 0.35 + 51, y * f2 * 0.35 + 23);
    const pool = 1.0 + 0.12 * (1 - sstep(th + 0.05, th + 0.4, a));
    const al = Math.min(1, m * dens * pool * (o.alpha ?? 0.96));
    const k = (y * S + x) * 4; od[k] = ink[0]; od[k + 1] = ink[1]; od[k + 2] = ink[2]; od[k + 3] = al * 255;
  }
  _pt('bg.pixels', t0); t0 = performance.now();
  g.putImageData(out, 0, 0);
  const bleed = o.bleed ?? 0.22;
  if (bleed > 0) {
    const h = canvas(S, S), hg = h.getContext('2d', { willReadFrequently: true });
    hg.filter = `blur(${Math.max(1, px * 0.014).toFixed(2)}px)`; hg.globalAlpha = bleed; hg.drawImage(c, 0, 0);
    hg.filter = 'none'; hg.globalAlpha = 1; hg.drawImage(c, 0, 0);
    _pt('bg.bleed', t0);
    return { c: h, S };
  }
  return { c, S };
}
/** Write a vertical column of brush characters (top -> bottom), multiplied onto the paper. Returns the next y. */
function writeColumn(g, R, text, cx, y0, fs, step, font, o = {}) {
  let y = y0;
  for (const ch of text) {
    if (ch === ' ') { y += step * 0.6; continue; }
    const k = 1 + (R() - 0.5) * (o.sizeVar ?? 0.08);
    const gl = brushGlyph(ch, font, fs * k, R, o);
    g.save(); g.globalCompositeOperation = o.mode || 'multiply';
    g.drawImage(gl.c, cx - gl.S / 2 + (R() - 0.5) * fs * (o.xVar ?? 0.05), y + step * 0.5 - gl.S / 2);
    g.restore();
    y += step * (1 + (R() - 0.5) * (o.stepVar ?? 0.06));
  }
  return y;
}

// ------------------------------------------------------------------ seals 印章
function seal(g, R, x, y, size, chars, style = 'baiwen', alpha = 0.88, mode = 'multiply') {
  const s = size;
  const c = canvas(Math.ceil(s) + 4, Math.ceil(s) + 4), q = c.getContext('2d', { willReadFrequently: true });
  q.translate(2, 2);
  const red = [176, 36, 30];
  if (style === 'baiwen') { q.fillStyle = rgba(...red, 1); q.fillRect(0, 0, s, s); q.globalCompositeOperation = 'destination-out'; }
  else { q.strokeStyle = rgba(...red, 1); q.lineWidth = s * 0.07; q.strokeRect(s * 0.05, s * 0.05, s * 0.9, s * 0.9); q.fillStyle = rgba(...red, 1); }
  q.fillStyle = style === 'baiwen' ? '#000' : rgba(...red, 1);
  q.textAlign = 'center'; q.textBaseline = 'middle';
  const k = chars.length;
  if (k === 4) {
    q.font = `${s * 0.44}px ${FONT_LI}`;
    // read right column top->bottom, then left column
    q.fillText(chars[0], s * 0.73, s * 0.28); q.fillText(chars[1], s * 0.73, s * 0.72);
    q.fillText(chars[2], s * 0.27, s * 0.28); q.fillText(chars[3], s * 0.27, s * 0.72);
  } else if (k === 2) {
    q.font = `${s * 0.5}px ${FONT_LI}`;
    q.fillText(chars[0], s * 0.5, s * 0.28); q.fillText(chars[1], s * 0.5, s * 0.72);
  } else { q.font = `${s * 0.7}px ${FONT_LI}`; q.fillText(chars, s * 0.5, s * 0.52); }
  // stamped texture: uneven ink, chipped edges
  q.globalCompositeOperation = 'destination-out';
  for (let i = 0; i < s * s * 0.05; i++) { q.fillStyle = `rgba(0,0,0,${0.2 + R() * 0.6})`; q.fillRect(R() * s, R() * s, 1 + R() * 1.6, 1 + R() * 1.6); }
  for (let i = 0; i < 6; i++) { q.fillStyle = `rgba(0,0,0,${0.08 + R() * 0.12})`; q.beginPath(); q.arc(R() * s, R() * s, s * (0.1 + R() * 0.25), 0, 7); q.fill(); }
  g.save(); g.globalAlpha = alpha; g.globalCompositeOperation = mode; g.drawImage(c, x - 2, y - 2); g.restore();
}

// ------------------------------------------------------------------ silk / paper grounds
// low-res noise canvas (smooth when scaled up) — values around mid-grey for soft-light blending
function noiseCanvas(R, vn, cw, ch, freq, oct = 4, contrast = 1) {
  const c = canvas(cw, ch), g = c.getContext('2d', { willReadFrequently: true }), img = g.createImageData(cw, ch), d = img.data;
  const ox = R() * 100, oy = R() * 100;
  for (let j = 0; j < ch; j++) for (let i = 0; i < cw; i++) {
    const v = clamp(128 + (vn.fbm(i * freq + ox, j * freq + oy, oct) - 0.5) * 255 * contrast, 0, 255);
    const k = (j * cw + i) * 4; d[k] = d[k + 1] = d[k + 2] = v; d[k + 3] = 255;
  }
  g.putImageData(img, 0, 0); return c;
}
let _grain = null;
function grainPattern(g, R) {
  if (!_grain) {
    const S = 128; _grain = canvas(S, S); const q = _grain.getContext('2d', { willReadFrequently: true }), img = q.createImageData(S, S), d = img.data;
    for (let i = 0; i < S * S; i++) { const v = R() < 0.5 ? 255 : 0; d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = v; d[i * 4 + 3] = Math.floor(R() * 22); }
    q.putImageData(img, 0, 0);
  }
  return g.createPattern(_grain, 'repeat');
}
function silkGround(g, R, vn, x, y, w, h, base, opts = {}) {
  const [r, gg, b] = base;
  g.save(); g.beginPath(); g.rect(x, y, w, h); g.clip();
  g.fillStyle = rgba(r, gg, b, 1); g.fillRect(x, y, w, h);
  // large-scale tone variation (age, uneven dye): low-res noise scaled up, soft-light
  const sc = opts.scale ?? 0.004;
  const nw = Math.max(4, Math.ceil(w / 24)), nh = Math.max(4, Math.ceil(h / 24));
  const nc = noiseCanvas(R, vn, nw, nh, sc * 24, 4, opts.contrast ?? 0.9);
  g.globalCompositeOperation = 'soft-light'; g.imageSmoothingEnabled = true; g.drawImage(nc, x, y, w, h);
  g.globalCompositeOperation = 'source-over';
  // grain
  g.fillStyle = grainPattern(g, R); g.globalAlpha = (opts.weave ?? 0.05) * 8; g.fillRect(x, y, w, h); g.globalAlpha = 1;
  // weave threads
  const th = opts.threads ?? 1;
  for (let i = 0; i < w; i += 2 + Math.floor(R() * 3)) { g.fillStyle = R() < 0.5 ? `rgba(255,250,235,${0.022 * th})` : `rgba(60,40,20,${0.02 * th})`; g.fillRect(x + i, y, 1, h); }
  for (let j = 0; j < h; j += 2 + Math.floor(R() * 3)) { g.fillStyle = R() < 0.5 ? `rgba(255,250,235,${0.02 * th})` : `rgba(60,40,20,${0.02 * th})`; g.fillRect(x, y + j, w, 1); }
  // edge darkening
  const edge = opts.edge ?? 0.12;
  if (edge > 0) {
    g.globalCompositeOperation = 'multiply';
    const k = Math.min(w, h) * 0.12;
    const mk = (x0, y0, x1, y1) => { const gr = g.createLinearGradient(x0, y0, x1, y1); gr.addColorStop(0, `rgba(150,120,80,${edge * 2})`); gr.addColorStop(1, 'rgba(255,255,255,0)'); return gr; };
    g.fillStyle = mk(x, 0, x + k, 0); g.fillRect(x, y, k, h);
    g.fillStyle = mk(x + w, 0, x + w - k, 0); g.fillRect(x + w - k, y, k, h);
    g.fillStyle = mk(0, y, 0, y + k); g.fillRect(x, y, w, k);
    g.fillStyle = mk(0, y + h, 0, y + h - k); g.fillRect(x, y + h - k, w, k);
  }
  g.restore();
}

function damask(g, R, x, y, w, h, light, cell = 46) {
  // woven cloud (云纹) damask motif, slightly lighter than ground
  g.save(); g.beginPath(); g.rect(x, y, w, h); g.clip();
  g.strokeStyle = light; g.lineWidth = 1.6;
  for (let j = -1, row = 0; j * cell < h + cell; j++, row++) for (let i = -1; i * cell < w + cell; i++) {
    const cx = x + i * cell + (row % 2) * cell / 2, cy = y + j * cell * 0.8;
    const r = cell * 0.16;
    g.beginPath();
    g.arc(cx - r, cy, r, Math.PI * 0.1, Math.PI * 1.6, true);
    g.arc(cx + r * 0.2, cy - r * 0.5, r * 0.8, Math.PI * 1.1, Math.PI * 0.2, false);
    g.arc(cx + r * 1.2, cy + r * 0.1, r * 0.7, Math.PI * 1.3, Math.PI * 0.6, false);
    g.stroke();
    g.beginPath(); g.moveTo(cx - r * 2, cy + r * 0.9); g.quadraticCurveTo(cx, cy + r * 1.6, cx + r * 2, cy + r * 0.8); g.stroke();
  }
  g.restore();
}

// ------------------------------------------------------------------ landscape painting
function ridge(R, keys, rough, iters = 6) {
  let pts = keys.map((p) => p.slice()); let disp = rough;
  for (let it = 0; it < iters; it++) {
    const np = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1]; np.push(a);
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      np.push([(a[0] + b[0]) / 2 + (R() - 0.5) * disp * len * 0.25, (a[1] + b[1]) / 2 + (R() - 0.5) * disp * len]);
    }
    np.push(pts[pts.length - 1]); pts = np; disp *= 0.58;
  }
  return pts;
}

function massif(g, R, top, baseY, o) {
  const col = o.col || INK;
  const C = (a) => rgba(col[0], col[1], col[2], a);
  let minY = Infinity; for (const p of top) minY = Math.min(minY, p[1]);
  const H = baseY - minY;
  g.save();
  g.beginPath(); g.moveTo(top[0][0], baseY); for (const p of top) g.lineTo(p[0], p[1]); g.lineTo(top[top.length - 1][0], baseY); g.closePath();
  g.clip();
  // body wash: darker near the contour, fading into mist below
  const gr = g.createLinearGradient(0, minY, 0, baseY);
  gr.addColorStop(0, C(o.a0)); gr.addColorStop(o.mid ?? 0.4, C(o.a0 * 0.45)); gr.addColorStop(1, C(0));
  g.fillStyle = gr; g.fillRect(top[0][0] - 5, minY - 5, top[top.length - 1][0] - top[0][0] + 10, H + 10);
  // contour-hugging wash (darker band just under the ridge)
  for (let i = 1; i < top.length - 1; i += 2) {
    const p = top[i], rr = (o.band ?? 14) * (0.6 + R() * 0.8);
    const gg = g.createRadialGradient(p[0], p[1] + rr * 0.3, 0, p[0], p[1] + rr * 0.3, rr * 2);
    gg.addColorStop(0, C(o.a0 * 0.35)); gg.addColorStop(1, C(0));
    g.fillStyle = gg; g.fillRect(p[0] - rr * 2, p[1] - rr * 2, rr * 4, rr * 4);
  }
  // folds: secondary ridges from local peaks
  const folds = [];
  for (let i = 3; i < top.length - 3; i++) {
    const p = top[i];
    if (p[1] < top[i - 2][1] && p[1] < top[i + 2][1] && R() < (o.foldP ?? 0.35)) {
      const nf = 1 + Math.floor(R() * 3);
      for (let f = 0; f < nf; f++) {
        const ang = Math.PI / 2 + (R() < 0.5 ? -1 : 1) * (0.35 + R() * 0.6);
        folds.push(wander(R, p[0], p[1] + 2, ang, H * (0.25 + R() * 0.5), 3, 0.18, 0.04));
      }
    }
  }
  for (const f of folds) stroke(g, f, (t) => 1.6 * (1 - t) + 0.4, C, (t) => o.foldA * (1 - t), 0.5, R);
  // 皴 texture strokes (hemp-fibre / axe-cut)
  const N = o.cun ?? 400;
  const sources = [];
  for (let i = 1; i < top.length - 1; i++) sources.push({ p: top[i], t: [top[i + 1][0] - top[i - 1][0], top[i + 1][1] - top[i - 1][1]] });
  for (const f of folds) for (let i = 1; i < f.length - 1; i += 3) sources.push({ p: f[i], t: [f[i + 1][0] - f[i - 1][0], f[i + 1][1] - f[i - 1][1]], fold: true });
  for (let k = 0; k < N; k++) {
    const s = sources[Math.floor(R() * sources.length)];
    const depth = Math.pow(R(), 1.8) * H * (s.fold ? 0.22 : 0.55);
    const tl = Math.hypot(s.t[0], s.t[1]) || 1;
    // fall line: follow the slope DOWNWARD (along the contour tangent), blended toward vertical
    let tx = s.t[0] / tl, ty = s.t[1] / tl; if (ty < 0) { tx = -tx; ty = -ty; }
    const steep = Math.min(1, ty * 2.2);
    let dx = tx * (0.35 + 0.5 * steep), dy = ty * (0.35 + 0.5 * steep) + 0.75;
    const dl = Math.hypot(dx, dy); dx /= dl; dy /= dl;
    const sx = s.p[0] + (R() - 0.5) * 10 + dx * depth * 0.4, sy = s.p[1] + dy * depth + 1;
    let ang = Math.atan2(dy, dx) + (R() - 0.5) * 0.25;
    if (o.axe) ang = Math.PI * 0.62 + (R() - 0.5) * 0.4;
    const L = (o.cunLen ?? 22) * (0.5 + R() * 1.1);
    const a = o.cunA * (1 - depth / (H * 0.6)) * (0.45 + R() * 0.75);
    if (a <= 0.004) continue;
    const w = o.axe ? (o.cunW ?? 4) * (0.6 + R() * 0.8) : (o.cunW ?? 1.4) * (0.55 + R() * 0.8);
    // 披麻皴: bundles of 2-3 nearly parallel fibres that curve as they descend
    const bundle = o.axe ? 1 : 1 + Math.floor(R() * 2.6);
    for (let q = 0; q < bundle; q++) {
      const off = (q - (bundle - 1) / 2) * w * 2.2;
      const pts = wander(R, sx - Math.sin(ang) * off, sy + Math.cos(ang) * off * 0.3, ang + (R() - 0.5) * 0.08, L * (0.8 + R() * 0.3), o.axe ? 2.2 : 2.4, o.axe ? 0.08 : 0.14, o.axe ? 0.02 : 0.035);
      stroke(g, pts, (t) => w * (0.35 + 0.65 * Math.sin(Math.PI * Math.min(1, 0.15 + t))), C, a * (q ? 0.8 : 1), o.axe ? 0.85 : 0.45, R);
    }
  }
  // 擦: broad, very light dry rubbing that models volume along the folds
  for (let k = 0; k < (o.rub ?? Math.round(N * 0.06)); k++) {
    const s = sources[Math.floor(R() * sources.length)];
    const pts = wander(R, s.p[0] + (R() - 0.5) * 20, s.p[1] + R() * H * 0.15, Math.PI / 2 + (R() - 0.5) * 0.9, H * (0.08 + R() * 0.12), 4, 0.2, 0.02);
    stroke(g, pts, 6 + R() * 8, C, o.cunA * 0.15, 0.9, R);
  }
  // light ochre / indigo tint (浅绛)
  if (o.tint) {
    const tg = g.createLinearGradient(0, minY, 0, baseY);
    tg.addColorStop(0, rgba(...o.tint, 0)); tg.addColorStop(0.3, rgba(...o.tint, o.tintA)); tg.addColorStop(1, rgba(...o.tint, 0));
    g.fillStyle = tg; g.fillRect(top[0][0], minY, top[top.length - 1][0] - top[0][0], H);
  }
  g.restore();
  // outline: broken, pressure-varying ridge line
  if (o.lineA > 0) {
    let i = 0;
    while (i < top.length - 2) {
      const len = 6 + Math.floor(R() * 26);
      const seg = top.slice(i, Math.min(top.length, i + len + 1));
      const w0 = o.lineW * (0.6 + R() * 0.8);
      stroke(g, seg, (t) => w0 * (0.5 + Math.sin(Math.PI * t) * 0.7), C, o.lineA * (0.65 + R() * 0.4), 0.25, R);
      i += len + (R() < 0.3 ? Math.floor(R() * 4) : 0);
    }
  }
  // 点苔 moss dots on the ridges
  const nd = o.dots ?? 0;
  for (let k = 0; k < nd; k++) {
    const p = top[Math.floor(R() * top.length)];
    const r = (o.dotR ?? 2.2) * (0.5 + R());
    dot(g, p[0] + (R() - 0.5) * 6, p[1] + R() * 5, r, C(o.dotA ?? 0.75));
  }
  return { minY, folds };
}

function mist(g, R, y0, y1, W, strength = 0.9, vn) {
  g.save(); g.globalCompositeOperation = 'destination-out';
  const gr = g.createLinearGradient(0, y0, 0, y1);
  gr.addColorStop(0, 'rgba(0,0,0,0)'); gr.addColorStop(0.3, `rgba(0,0,0,${strength * 0.55})`); gr.addColorStop(0.5, `rgba(0,0,0,${strength})`); gr.addColorStop(0.7, `rgba(0,0,0,${strength * 0.55})`); gr.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = gr; g.fillRect(0, y0, W, y1 - y0);
  for (let k = 0; k < 26; k++) {
    const cx = R() * W, cy = lerp(y0, y1, 0.3 + R() * 0.4), rx = W * (0.08 + R() * 0.2), ry = (y1 - y0) * (0.25 + R() * 0.35);
    const rg = g.createRadialGradient(cx, cy, 0, cx, cy, rx);
    rg.addColorStop(0, `rgba(0,0,0,${strength * 0.5})`); rg.addColorStop(1, 'rgba(0,0,0,0)');
    g.save(); g.translate(cx, cy); g.scale(1, ry / rx); g.translate(-cx, -cy);
    g.fillStyle = rg; g.fillRect(cx - rx, cy - rx, rx * 2, rx * 2); g.restore();
  }
  g.restore(); void vn;
}

function pine(g, R, x, y, h, lean = 0, scale = 1) {
  const C = (a) => ink(a);
  // trunk: wandering spine with lean
  const spine = []; let px = x, py = y, a = -Math.PI / 2 + lean;
  const n = 26;
  for (let i = 0; i <= n; i++) { spine.push([px, py]); a += (R() - 0.5) * 0.22 - lean * 0.02; px += Math.cos(a) * h / n; py += Math.sin(a) * h / n; }
  const tw0 = 12 * scale, tw1 = 3 * scale;
  // ochre wash body
  const L = [], Rr = [];
  for (let i = 0; i < spine.length; i++) {
    const t = i / (spine.length - 1), w = lerp(tw0, tw1, t);
    const p = spine[i], q = spine[Math.min(spine.length - 1, i + 1)], pp = spine[Math.max(0, i - 1)];
    let dx = q[0] - pp[0], dy = q[1] - pp[1]; const l = Math.hypot(dx, dy) || 1; dx /= l; dy /= l;
    L.push([p[0] - dy * w * 0.5, p[1] + dx * w * 0.5]); Rr.push([p[0] + dy * w * 0.5, p[1] - dx * w * 0.5]);
  }
  g.fillStyle = 'rgba(140,88,46,0.34)'; g.beginPath(); g.moveTo(...L[0]); for (const p of L) g.lineTo(...p); for (let i = Rr.length - 1; i >= 0; i--) g.lineTo(...Rr[i]); g.closePath(); g.fill();
  // shadow-side ink wash on the trunk
  const mid = L.map((p, i) => [(p[0] * 0.35 + Rr[i][0] * 0.65), (p[1] * 0.35 + Rr[i][1] * 0.65)]);
  stroke(g, mid, (t) => lerp(tw0, tw1, t) * 0.55, C, 0.16, 0.6, R);
  stroke(g, L, (t) => 1.7 * scale * (1 - t * 0.5), C, 0.85, 0.3, R);
  stroke(g, Rr, (t) => 1.3 * scale * (1 - t * 0.5), C, 0.75, 0.4, R);
  // bark scales (鳞皴)
  for (let i = 1; i < spine.length - 2; i++) {
    const t = i / (spine.length - 1), w = lerp(tw0, tw1, t);
    for (let k = 0; k < 2; k++) {
      if (R() < 0.45) continue;
      const p = spine[i], ox = (R() - 0.5) * w * 0.7, oy = (R() - 0.5) * (h / 26);
      g.strokeStyle = C(0.35 + R() * 0.35); g.lineWidth = (0.6 + R() * 0.6) * scale;
      g.beginPath(); g.ellipse(p[0] + ox, p[1] + oy, w * (0.12 + R() * 0.16), w * (0.1 + R() * 0.12), R() * 3, R() * 3, R() * 3 + Math.PI * (0.8 + R())); g.stroke();
    }
    if (R() < 0.5) dot(g, spine[i][0] + (R() - 0.5) * w * 0.8, spine[i][1], 0.9 * scale, C(0.6));
  }
  // branches + needle fans
  const nb = 5 + Math.floor(R() * 4);
  const clusters = [];
  for (let b = 0; b < nb; b++) {
    const t = 0.35 + 0.62 * (b / nb) + (R() - 0.5) * 0.08;
    const p = spine[Math.min(spine.length - 1, Math.floor(t * (spine.length - 1)))];
    const side = b % 2 ? 1 : -1;
    const ang = (side > 0 ? 0 : Math.PI) + (R() - 0.3) * 0.5 * side + (side > 0 ? 0.15 : -0.15);
    const bl = h * (0.18 + R() * 0.25) * (1.1 - t * 0.5);
    const br = wander(R, p[0], p[1], ang, bl, 3, 0.35, 0);
    stroke(g, br, (tt) => 3.2 * scale * (1 - tt * 0.8), C, 0.8, 0.3, R);
    for (let k = Math.floor(br.length * 0.35); k < br.length; k += 3 + Math.floor(R() * 3)) clusters.push(br[k]);
    clusters.push(br[br.length - 1]);
  }
  clusters.push(spine[spine.length - 1]);
  for (const c of clusters) {
    const r = (9 + R() * 8) * scale;
    // dark wash behind the needles
    const gg = g.createRadialGradient(c[0], c[1] - r * 0.2, 0, c[0], c[1] - r * 0.2, r * 1.3);
    gg.addColorStop(0, 'rgba(40,50,45,0.28)'); gg.addColorStop(1, 'rgba(40,50,45,0)');
    g.fillStyle = gg; g.beginPath(); g.ellipse(c[0], c[1] - r * 0.2, r * 1.4, r * 0.8, 0, 0, Math.PI * 2); g.fill();
    const fans = 2 + Math.floor(R() * 2);
    for (let f = 0; f < fans; f++) {
      const fx = c[0] + (R() - 0.5) * r * 1.2, fy = c[1] + (R() - 0.5) * r * 0.5;
      const nn = 9 + Math.floor(R() * 9), span = Math.PI * (0.75 + R() * 0.35), a0 = -Math.PI / 2 - span / 2 + (R() - 0.5) * 0.4;
      for (let k = 0; k < nn; k++) {
        const aa = a0 + (k / (nn - 1)) * span + (R() - 0.5) * 0.1;
        const ll = r * (0.6 + R() * 0.45);
        g.strokeStyle = C(0.5 + R() * 0.4); g.lineWidth = (0.7 + R() * 0.5) * scale;
        g.beginPath(); g.moveTo(fx, fy); g.lineTo(fx + Math.cos(aa) * ll, fy + Math.sin(aa) * ll * 0.8); g.stroke();
      }
    }
  }
}

function leafTree(g, R, x, y, h, kind = 0, a = 0.7) {
  const C = (al) => ink(al);
  const trunk = wander(R, x, y, -Math.PI / 2 + (R() - 0.5) * 0.3, h * 0.55, 2.5, 0.25, 0);
  stroke(g, trunk, (t) => 2.4 * (1 - t * 0.6), C, a, 0.2, R);
  const top = trunk[trunk.length - 1];
  for (let b = 0; b < 3; b++) stroke(g, wander(R, top[0], top[1], -Math.PI / 2 + (R() - 0.5) * 1.6, h * 0.25, 2, 0.3, 0), 1.1, C, a * 0.8, 0.2, R);
  const nd = 30 + Math.floor(R() * 40);
  const lobes = [...Array(3)].map(() => [top[0] + (R() - 0.5) * h * 0.5, top[1] - h * (0.05 + R() * 0.2), h * (0.12 + R() * 0.14)]);
  for (let k = 0; k < nd; k++) {
    const lb = lobes[k % 3], rr = lb[2] * Math.sqrt(R()), th = R() * Math.PI * 2;
    const dx = lb[0] + Math.cos(th) * rr * 1.3, dy = lb[1] + Math.sin(th) * rr * 0.7;
    if (kind === 0) dot(g, dx, dy, (0.8 + R() * 1.2) * Math.min(1.4, h / 20), C(a * (0.35 + R() * 0.55)));
    else { g.strokeStyle = C(a * (0.4 + R() * 0.5)); g.lineWidth = 1.2; g.beginPath(); g.moveTo(dx - 2.5, dy); g.lineTo(dx + 2.5, dy + (R() - 0.5) * 2); g.stroke(); }
  }
}

function pavilion(g, R, x, y, s) {
  const C = (a) => ink(a);
  // platform
  stroke(g, [[x - s * 0.7, y], [x + s * 0.7, y]], 1.6, C, 0.8, 0.2, R);
  stroke(g, [[x - s * 0.62, y + s * 0.12], [x + s * 0.66, y + s * 0.12]], 1.0, C, 0.5, 0.3, R);
  // posts
  for (const px of [-0.42, 0.42, -0.15, 0.17]) stroke(g, [[x + px * s, y], [x + px * s, y - s * 0.62]], 1.2, C, 0.8, 0, R);
  // figure (seated scholar)
  g.fillStyle = 'rgba(245,240,228,0.9)'; g.beginPath(); g.moveTo(x - s * 0.05, y - s * 0.02); g.lineTo(x + s * 0.12, y - s * 0.02); g.lineTo(x + s * 0.06, y - s * 0.24); g.closePath(); g.fill();
  g.strokeStyle = C(0.7); g.lineWidth = 0.8; g.stroke();
  dot(g, x + s * 0.06, y - s * 0.29, s * 0.045, C(0.85));
  // thatched pyramidal roof
  g.fillStyle = C(0.28); g.beginPath(); g.moveTo(x - s * 0.72, y - s * 0.6); g.quadraticCurveTo(x - s * 0.2, y - s * 0.75, x, y - s * 1.15); g.quadraticCurveTo(x + s * 0.2, y - s * 0.75, x + s * 0.74, y - s * 0.58); g.closePath(); g.fill();
  for (let k = 0; k < 18; k++) { const t = R(); stroke(g, [[x + (t - 0.5) * s * 1.3, y - s * 0.62], [x + (t - 0.5) * s * 0.3, y - s * 1.08]], 0.8, C, 0.35, 0.4, R); }
  stroke(g, [[x - s * 0.74, y - s * 0.6], [x - s * 0.2, y - s * 0.72], [x, y - s * 1.15], [x + s * 0.2, y - s * 0.72], [x + s * 0.76, y - s * 0.58]], 1.4, C, 0.85, 0.2, R);
}

/** Paints the ink landscape into g (canvas 2d) within w x h. Returns nothing. */
function paintLandscape(base, R, w, h) {
  const vn = makeVN(R);
  const L = canvas(w, h), g = L.getContext('2d', { willReadFrequently: true });
  g.lineCap = 'round'; g.lineJoin = 'round';
  const X = (u) => u * w, Y = (v) => v * h;
  // ---------- far peaks (pale, bluish)
  const farCol = [58, 70, 82];
  const far1 = ridge(R, [[X(-0.02), Y(0.40)], [X(0.18), Y(0.27)], [X(0.30), Y(0.22)], [X(0.42), Y(0.27)], [X(0.52), Y(0.15)], [X(0.60), Y(0.075)], [X(0.68), Y(0.12)], [X(0.80), Y(0.20)], [X(0.90), Y(0.18)], [X(1.02), Y(0.30)]], 0.5);
  massif(g, R, far1, Y(0.48), { col: farCol, a0: 0.25, mid: 0.33, cun: 650, cunA: 0.13, cunLen: 26, foldA: 0.16, foldP: 0.55, lineW: 1.6, lineA: 0.45, dots: 110, dotA: 0.42, dotR: 1.9, band: 18, tint: [60, 90, 105], tintA: 0.10 });
  mist(g, R, Y(0.29), Y(0.48), w, 0.75);
  // distant temple roofs among trees, right
  for (let k = 0; k < 6; k++) leafTree(g, R, X(0.71 + R() * 0.12), Y(0.36 + R() * 0.02), 10 + R() * 8, 0, 0.28);
  g.fillStyle = ink(0.45); g.beginPath(); g.moveTo(X(0.735), Y(0.352)); g.lineTo(X(0.785), Y(0.352)); g.lineTo(X(0.775), Y(0.343)); g.lineTo(X(0.745), Y(0.343)); g.closePath(); g.fill();
  stroke(g, [[X(0.741), Y(0.352)], [X(0.741), Y(0.364)]], 1, ink, 0.5); stroke(g, [[X(0.779), Y(0.352)], [X(0.779), Y(0.364)]], 1, ink, 0.5);
  // ---------- middle massif with cliffs + waterfall (left/centre)
  const mid = ridge(R, [[X(-0.03), Y(0.62)], [X(0.04), Y(0.42)], [X(0.14), Y(0.33)], [X(0.25), Y(0.36)], [X(0.33), Y(0.30)], [X(0.40), Y(0.38)], [X(0.47), Y(0.43)], [X(0.56), Y(0.49)], [X(0.66), Y(0.56)], [X(0.72), Y(0.62)]], 0.45);
  massif(g, R, mid, Y(0.70), { a0: 0.50, mid: 0.36, cun: 2400, cunA: 0.30, cunLen: 28, cunW: 1.6, foldA: 0.42, foldP: 0.6, lineW: 2.9, lineA: 0.85, dots: 200, dotA: 0.85, dotR: 2.5, band: 22, tint: [150, 105, 60], tintA: 0.12 });
  // cliff faces with axe-cut strokes
  const cliff = ridge(R, [[X(0.30), Y(0.47)], [X(0.36), Y(0.40)], [X(0.43), Y(0.44)], [X(0.50), Y(0.50)]], 0.3, 4);
  massif(g, R, cliff, Y(0.60), { a0: 0.36, mid: 0.5, cun: 420, cunA: 0.3, cunLen: 15, cunW: 4.5, axe: true, foldA: 0.26, foldP: 0.35, lineW: 2.4, lineA: 0.8, dots: 30, band: 10 });
  // waterfall carved out of the cliff
  {
    const wx = X(0.415), y0 = Y(0.405), y1 = Y(0.60);
    g.save(); g.globalCompositeOperation = 'destination-out';
    for (let pass = 0; pass < 3; pass++) {
      const ww = [7, 11, 16][pass], aa = [1, 0.6, 0.3][pass];
      g.fillStyle = `rgba(0,0,0,${aa})`; g.beginPath();
      g.moveTo(wx - ww * 0.4, y0); g.bezierCurveTo(wx - ww * 0.5, y0 + (y1 - y0) * 0.3, wx - ww * 0.8, y0 + (y1 - y0) * 0.6, wx - ww, y1);
      g.lineTo(wx + ww, y1); g.bezierCurveTo(wx + ww * 0.7, y0 + (y1 - y0) * 0.6, wx + ww * 0.45, y0 + (y1 - y0) * 0.3, wx + ww * 0.4, y0); g.closePath(); g.fill();
    }
    g.restore();
    for (let k = 0; k < 9; k++) { const ox = (R() - 0.5) * 8; stroke(g, [[wx + ox * 0.5, y0 + 8 + R() * 20], [wx + ox, y0 + (y1 - y0) * (0.4 + R() * 0.5)]], 0.7, ink, 0.12 + R() * 0.1, 0.6, R); }
    stroke(g, ridge(R, [[wx - 6, y0], [wx - 10, y1]], 0.1, 3), 2.2, ink, 0.7, 0.4, R);
    stroke(g, ridge(R, [[wx + 6, y0], [wx + 12, y1]], 0.1, 3), 1.8, ink, 0.6, 0.4, R);
  }
  // trees on the middle ridges
  for (let k = 0; k < 22; k++) { const p = mid[Math.floor(R() * mid.length * 0.75)]; leafTree(g, R, p[0], p[1] + 3, 10 + R() * 12, k % 2, 0.55); }
  mist(g, R, Y(0.54), Y(0.71), w, 0.82);
  // ---------- right middle-distance hill and far shore
  const rmid = ridge(R, [[X(0.55), Y(0.68)], [X(0.68), Y(0.585)], [X(0.80), Y(0.55)], [X(0.92), Y(0.58)], [X(1.03), Y(0.63)]], 0.35);
  massif(g, R, rmid, Y(0.72), { a0: 0.32, mid: 0.4, cun: 650, cunA: 0.18, cunLen: 18, foldA: 0.26, lineW: 2.0, lineA: 0.62, dots: 70, dotA: 0.65, band: 12, tint: [70, 95, 110], tintA: 0.1 });
  for (let k = 0; k < 10; k++) leafTree(g, R, X(0.66 + R() * 0.3), Y(0.585 + R() * 0.02), 12 + R() * 10, 1, 0.5);
  mist(g, R, Y(0.655), Y(0.745), w, 0.7);
  // ---------- foreground rocks (left), pines, pavilion, water
  const fg = ridge(R, [[X(-0.03), Y(0.70)], [X(0.06), Y(0.66)], [X(0.16), Y(0.68)], [X(0.26), Y(0.74)], [X(0.33), Y(0.80)], [X(0.40), Y(0.87)], [X(0.48), Y(0.93)], [X(0.52), Y(1.02)]], 0.4);
  massif(g, R, fg, Y(1.02), { a0: 0.56, mid: 0.5, cun: 1500, cunA: 0.36, cunLen: 20, cunW: 1.9, foldA: 0.5, foldP: 0.65, lineW: 3.6, lineA: 0.92, dots: 140, dotA: 0.92, dotR: 3.0, band: 20, tint: [150, 100, 55], tintA: 0.15 });
  const fg2 = ridge(R, [[X(-0.04), Y(0.93)], [X(0.04), Y(0.87)], [X(0.16), Y(0.80)], [X(0.24), Y(0.83)], [X(0.30), Y(0.90)], [X(0.36), Y(1.02)]], 0.35, 5);
  massif(g, R, fg2, Y(1.02), { a0: 0.48, mid: 0.5, cun: 480, cunA: 0.36, cunLen: 13, cunW: 4.2, axe: true, foldA: 0.36, lineW: 3.2, lineA: 0.9, dots: 45, band: 12, tint: [150, 100, 55], tintA: 0.14 });
  pine(g, R, X(0.15), Y(0.71), h * 0.33, 0.12, 1.5);
  pine(g, R, X(0.23), Y(0.745), h * 0.26, -0.10, 1.25);
  pine(g, R, X(0.07), Y(0.695), h * 0.19, 0.28, 1.05);
  // pavilion on a low spit, bridge
  const spit = ridge(R, [[X(0.50), Y(0.86)], [X(0.58), Y(0.835)], [X(0.70), Y(0.83)], [X(0.80), Y(0.85)], [X(0.86), Y(0.875)]], 0.25, 5);
  massif(g, R, spit, Y(0.90), { a0: 0.3, mid: 0.5, cun: 150, cunA: 0.18, cunLen: 10, lineW: 2, lineA: 0.7, dots: 25, band: 8 });
  pavilion(g, R, X(0.66), Y(0.836), w * 0.085);
  for (let k = 0; k < 5; k++) leafTree(g, R, X(0.72 + R() * 0.1), Y(0.84), 26 + R() * 18, k % 2, 0.65);
  stroke(g, [[X(0.43), Y(0.875)], [X(0.52), Y(0.862)]], 1.6, ink, 0.75, 0.3, R);
  stroke(g, [[X(0.43), Y(0.882)], [X(0.52), Y(0.870)]], 1.0, ink, 0.5, 0.3, R);
  for (const bx of [0.45, 0.48, 0.505]) stroke(g, [[X(bx), Y(0.866 + (0.52 - bx) * 0.12)], [X(bx), Y(0.89)]], 0.9, ink, 0.6);
  // water ripples & reeds
  for (let k = 0; k < 26; k++) {
    const yy = Y(0.89 + R() * 0.1), xx = X(0.45 + R() * 0.5), ll = w * (0.03 + R() * 0.07);
    stroke(g, wander(R, xx, yy, 0, ll, 4, 0.12, 0), 0.8, ink, 0.12 + R() * 0.12, 0.5, R);
  }
  // a small fishing boat drifting on the misty water
  {
    const bx = X(0.74), by = Y(0.945), bl = w * 0.07;
    g.fillStyle = ink(0.55); g.beginPath(); g.moveTo(bx - bl / 2, by); g.quadraticCurveTo(bx, by + bl * 0.16, bx + bl / 2, by - bl * 0.04); g.quadraticCurveTo(bx, by + bl * 0.05, bx - bl / 2, by); g.fill();
    stroke(g, [[bx - bl * 0.52, by - 1], [bx + bl * 0.5, by - bl * 0.05]], 1.2, ink, 0.8, 0.2, R);
    g.fillStyle = ink(0.35); g.beginPath(); g.ellipse(bx - bl * 0.1, by - bl * 0.07, bl * 0.12, bl * 0.06, 0, Math.PI, 0); g.fill();   // 篷 awning
    dot(g, bx + bl * 0.22, by - bl * 0.12, bl * 0.03, ink(0.85));                                                                  // fisherman (straw hat)
    stroke(g, [[bx + bl * 0.24, by - bl * 0.1], [bx + bl * 0.55, by - bl * 0.42]], 0.8, ink, 0.7, 0, R);                         // rod
    for (let k = 0; k < 4; k++) stroke(g, wander(R, bx - bl * 0.6 + k * bl * 0.3, by + 3 + k, 0, bl * 0.4, 4, 0.1, 0), 0.7, ink, 0.12, 0.4, R);
  }
  // bottom-right foreground boulder
  const br = ridge(R, [[X(0.80), Y(1.02)], [X(0.86), Y(0.95)], [X(0.93), Y(0.94)], [X(1.02), Y(0.96)]], 0.3, 5);
  massif(g, R, br, Y(1.02), { a0: 0.45, mid: 0.5, cun: 160, cunA: 0.3, cunLen: 10, cunW: 3.5, axe: true, lineW: 2.6, lineA: 0.85, dots: 20, band: 10 });

  // composite ink layer over silk with multiply
  const b = base.getContext('2d', { willReadFrequently: true });
  b.save(); b.globalCompositeOperation = 'multiply'; b.drawImage(L, 0, 0); b.restore();
  void vn;
  return { X, Y };
}

// ------------------------------------------------------------------ scroll 中堂 (painting + mounting)
/**
 * Full hanging-scroll texture. Physical layout (metres): width 0.90, height 1.92.
 * Returns { map, bump, layout } (layout in metres for geometry).
 */
export async function makeScroll(R, Y = null) {
  const y = async (l) => { if (Y) await Y(l); };
  const PPM = 1200;
  const Wm = 0.90, Hm = 1.92, W = Math.round(Wm * PPM), H = Math.round(Hm * PPM);
  const lay = { tian: 0.42, geTop: 0.07, paint: 1.18, geBot: 0.05, di: 0.20, bian: 0.07 };
  const px = (m) => Math.round(m * PPM);
  const c = canvas(W, H), g = c.getContext('2d', { willReadFrequently: true });
  const vn = makeVN(R);
  // mounting: 天头/地头 pale blue-grey silk with cloud damask
  const blue = [178, 188, 184], cream = [214, 202, 174];
  silkGround(g, R, vn, 0, 0, W, px(lay.tian), blue, { scale: 0.004, weave: 0.035, edge: 0.03, contrast: 0.28 });
  silkGround(g, R, vn, 0, H - px(lay.di), W, px(lay.di), blue, { scale: 0.004, weave: 0.035, edge: 0.03, contrast: 0.28 });
  damask(g, R, 0, 0, W, px(lay.tian), 'rgba(236,242,238,0.13)');
  damask(g, R, 0, H - px(lay.di), W, px(lay.di), 'rgba(236,242,238,0.13)');
  // 隔水 + 边 cream
  const y0 = px(lay.tian), yP = y0 + px(lay.geTop), yP1 = yP + px(lay.paint), y1 = yP1 + px(lay.geBot);
  silkGround(g, R, vn, 0, y0, W, y1 - y0, cream, { scale: 0.005, weave: 0.045, edge: 0.0, contrast: 0.35 });
  // 惊燕 strips on the 天头
  for (const f of [1 / 3, 2 / 3]) {
    const sx = Math.round(W * f - px(0.011));
    silkGround(g, R, vn, sx, 0, px(0.022), px(lay.tian), cream, { scale: 0.01, weave: 0.05, edge: 0.0, contrast: 0.3 });
    g.fillStyle = 'rgba(70,50,30,0.25)'; g.fillRect(sx - 1, 0, 1, px(lay.tian)); g.fillRect(sx + px(0.022), 0, 1, px(lay.tian));
  }
  await y('scroll:mount');
  // painting core (silk)
  const pX = px(lay.bian), pW = W - 2 * px(lay.bian), pH = px(lay.paint);
  const pc = canvas(pW, pH), pg = pc.getContext('2d', { willReadFrequently: true });
  silkGround(pg, R, vn, 0, 0, pW, pH, [200, 178, 136], { scale: 0.003, weave: 0.035, edge: 0.16, contrast: 0.7, threads: 0.6 });
  await y('scroll:silk');
  paintLandscape(pc, R, pW, pH);
  await y('scroll:landscape');
  // inscription (題款) upper left: four lines of 楷 running right -> left, then the date/signature line
  {
    const lines = ['雨過千山翠欲流', '松聲泉韻兩悠悠', '茅亭獨坐無人到', '一片閒雲伴我留', '丙申秋日寫於聽雨堂 松泉'];
    const fs = Math.round(pW * 0.033), step = fs * 1.02;
    let cx = pW * 0.30, yEnd = 0;
    for (let li = 0; li < lines.length; li++) {
      const sig = li === 4;
      yEnd = writeColumn(pg, R, lines[li], cx, pH * 0.045 + (sig ? fs * 0.7 : 0), sig ? fs * 0.82 : fs, sig ? step * 0.86 : step, FONT_KAI,
        { wobble: 0.02, rough: 0.008, press: 0.03, dry: 0.35, alpha: 0.9, bleed: 0.3, skew: 0.14 });
      cx -= fs * 1.22;
    }
    seal(pg, R, cx + fs * 0.65, yEnd + fs * 0.25, fs * 1.2, '松泉', 'baiwen');
    seal(pg, R, cx + fs * 0.7, yEnd + fs * 1.6, fs * 1.1, '聽雨', 'zhuwen');
    // collectors' seals
    seal(pg, R, pW * 0.86, pH * 0.93, fs * 1.8, '松泉珍藏', 'zhuwen', 0.62);
    seal(pg, R, pW * 0.03, pH * 0.925, fs * 1.6, '子孫寶之', 'baiwen', 0.55);
    seal(pg, R, pW * 0.90, pH * 0.04, fs * 1.3, '神品', 'zhuwen', 0.5);
  }
  await y('scroll:inscription');
  // ageing of the painting: foxing, tone, faint creases
  ageing(pg, R, vn, pW, pH, 1.0);
  await y('scroll:age');
  g.drawImage(pc, pX, yP);
  // 局条 thin borders around the painting & between bands
  g.fillStyle = 'rgba(92,66,40,0.75)';
  g.fillRect(pX - 4, yP - 4, pW + 8, 2); g.fillRect(pX - 4, yP1 + 2, pW + 8, 2);
  g.fillRect(pX - 4, yP - 4, 2, pH + 8); g.fillRect(pX + pW + 2, yP - 4, 2, pH + 8);
  g.fillStyle = 'rgba(240,232,210,0.6)';
  g.fillRect(pX - 2, yP - 2, pW + 4, 2); g.fillRect(pX - 2, yP1, pW + 4, 2);
  g.fillStyle = 'rgba(80,60,40,0.35)'; g.fillRect(0, y0 - 1, W, 2); g.fillRect(0, y1 - 1, W, 2);
  // whole-scroll ageing (light)
  ageing(g, R, vn, W, H, 0.55);
  await y('scroll:age2');
  // bump: weave + horizontal creases from rolling + seams
  const bc = canvas(W >> 1, H >> 1), bg = bc.getContext('2d', { willReadFrequently: true });   // r5: CPU canvas (read back for the normal map)
  bg.fillStyle = '#808080'; bg.fillRect(0, 0, bc.width, bc.height);
  for (let i = 0; i < bc.width; i += 1) { bg.fillStyle = `rgba(${R() < 0.5 ? 255 : 0},${R() < 0.5 ? 255 : 0},128,0.04)`; bg.fillRect(i, 0, 1, bc.height); }
  for (let k = 0; k < 22; k++) {
    const yy = R() * bc.height, a = 0.06 + R() * 0.12;
    bg.strokeStyle = `rgba(255,255,255,${a})`; bg.lineWidth = 1.5; bg.beginPath(); bg.moveTo(0, yy); for (let x = 0; x <= bc.width; x += 20) bg.lineTo(x, yy + Math.sin(x * 0.02 + k) * 1.5); bg.stroke();
    bg.strokeStyle = `rgba(0,0,0,${a})`; bg.beginPath(); bg.moveTo(0, yy + 2); for (let x = 0; x <= bc.width; x += 20) bg.lineTo(x, yy + 2 + Math.sin(x * 0.02 + k) * 1.5); bg.stroke();
  }
  const seam = (yy) => { bg.fillStyle = 'rgba(0,0,0,0.35)'; bg.fillRect(0, yy / 2, bc.width, 1); bg.fillStyle = 'rgba(255,255,255,0.25)'; bg.fillRect(0, yy / 2 + 1, bc.width, 1); };
  seam(y0); seam(yP); seam(yP1); seam(y1);
  await y('scroll:bump');
  const nrm = normalFromHeight(bc, 1.6);
  return { map: tex(c, { aniso: 16 }), normal: tex(nrm, { srgb: false }), size: [Wm, Hm], layout: lay };
}

function ageing(g, R, vn, w, h, k = 1) {
  g.save();
  g.globalCompositeOperation = 'multiply';
  // tone blotches
  for (let i = 0; i < 26 * k; i++) {
    const x = R() * w, y = R() * h, r = (0.05 + R() * 0.18) * Math.max(w, h);
    const gr = g.createRadialGradient(x, y, 0, x, y, r);
    gr.addColorStop(0, `rgba(190,160,115,${0.05 + R() * 0.06})`); gr.addColorStop(1, 'rgba(190,160,115,0)');
    g.fillStyle = gr; g.fillRect(x - r, y - r, 2 * r, 2 * r);
  }
  // foxing
  for (let i = 0; i < 160 * k; i++) {
    const x = R() * w, y = R() * h, r = 0.6 + R() * R() * 5;
    g.fillStyle = `rgba(150,105,60,${0.08 + R() * 0.2})`; g.beginPath(); g.arc(x, y, r, 0, 7); g.fill();
  }
  // edge darkening
  const eg = g.createLinearGradient(0, 0, w, 0);
  eg.addColorStop(0, 'rgba(160,130,90,0.25)'); eg.addColorStop(0.06, 'rgba(255,255,255,0)'); eg.addColorStop(0.94, 'rgba(255,255,255,0)'); eg.addColorStop(1, 'rgba(160,130,90,0.25)');
  g.fillStyle = eg; g.fillRect(0, 0, w, h);
  // rolling creases (subtle light/dark lines)
  g.globalCompositeOperation = 'source-over';
  for (let i = 0; i < 7 * k; i++) {
    const y = R() * h, a = 0.025 + R() * 0.03, ph = R() * 6;
    for (const [col, dy] of [[`rgba(255,248,230,${a})`, 0], [`rgba(60,40,20,${a * 0.8})`, 2]]) {
      g.strokeStyle = col; g.lineWidth = 1.4; g.beginPath();
      for (let x = 0; x <= w; x += 24) { const yy = y + dy + Math.sin(x * 0.006 + ph) * 3; x ? g.lineTo(x, yy) : g.moveTo(x, yy); }
      g.stroke();
    }
  }
  g.restore(); void vn;
}

// ------------------------------------------------------------------ couplets 楹聯
/** One couplet scroll. text: 7 chars. side: 'right' (上聯) or 'left' (下聯). Size 0.29 x 1.74 m.
 *  Returns { map, mr (ORM: R ao=1, G rough, B metal for the gold flecks), normal, size }. */
export const PROF = { on: false, t: {} };
const _pt = (k, t0) => { if (PROF.on) PROF.t[k] = (PROF.t[k] || 0) + performance.now() - t0; };
export async function makeCouplet(R, text, side, small, Y = null) {
  const y = async (l) => { if (Y) await Y(l); };
  let t0 = performance.now();
  const W = 640, H = 3840, PPM = W / 0.29;
  const px = (m) => Math.round(m * PPM);
  const lay = { tian: 0.22, core: 1.40, di: 0.12, bian: 0.035 };
  const c = canvas(W, H), g = c.getContext('2d', { willReadFrequently: true });   // r5: CPU canvases: the relief reads the image back (a GPU readback stalled ~0.4 s on a busy cold load)
  const mr = canvas(W >> 1, H >> 1), m = mr.getContext('2d', { willReadFrequently: true });
  m.fillStyle = 'rgb(255,225,0)'; m.fillRect(0, 0, mr.width, mr.height);
  const vn = makeVN(R);
  silkGround(g, R, vn, 0, 0, W, H, [178, 188, 184], { scale: 0.003, weave: 0.035, edge: 0.03, contrast: 0.28 });
  damask(g, R, 0, 0, W, H, 'rgba(236,242,238,0.12)', 80);
  const cx0 = px(lay.bian), cy0 = px(lay.tian), cw = W - 2 * cx0, ch = px(lay.core);
  // cream 灑金 paper with gold-leaf flecks
  const pc = canvas(cw, ch), pg = pc.getContext('2d', { willReadFrequently: true });
  silkGround(pg, R, vn, 0, 0, cw, ch, [226, 206, 166], { scale: 0.003, weave: 0.03, edge: 0.12 });
  const flecks = [];
  for (let i = 0; i < 300; i++) {
    const x = R() * cw, y = R() * ch, r = 3 + R() * R() * 18, n = 4 + Math.floor(R() * 3), rot = R() * 6;
    const pts = []; for (let k = 0; k < n; k++) { const a = rot + (k / n) * Math.PI * 2, rr = r * (0.5 + R() * 0.7); pts.push([x + Math.cos(a) * rr, y + Math.sin(a) * rr]); }
    flecks.push(pts);
    pg.fillStyle = rgba(205 + R() * 30, 160 + R() * 30, 70 + R() * 30, 0.85); pg.beginPath(); pg.moveTo(...pts[0]); for (const p of pts) pg.lineTo(...p); pg.closePath(); pg.fill();
  }
  _pt('cpl.ground', t0); await y('cpl:ground'); t0 = performance.now();
  // main text: large 楷, brush-written (pressure, wander, dry-brush, pooling, bleed)
  const fs = Math.round(cw * 0.76), step = ch / 7.15;
  writeColumn(pg, R, text, cw / 2, step * 0.08, fs, step, FONT_KAI, { wobble: 0.012, rough: 0.004, press: 0.022, pressVar: 0.38, dry: 0.75, alpha: 0.95, bleed: 0.2, xVar: 0.035, sizeVar: 0.07, stepVar: 0.03 });
  _pt('cpl.main', t0); await y('cpl:main'); t0 = performance.now();
  // small inscription (上款 right top / 下款 left bottom) + seals
  {
    const sf = Math.round(cw * 0.105);
    const o = { wobble: 0.02, rough: 0.008, press: 0.03, dry: 0.3, alpha: 0.88, bleed: 0.3, skew: 0.14, sizeVar: 0.1 };
    if (side === 'right') writeColumn(pg, R, small, cw * 0.88, ch * 0.012, sf, sf * 1.04, FONT_KAI, o);
    else {
      const y = writeColumn(pg, R, small, cw * 0.12, ch * 0.66, sf, sf * 1.04, FONT_KAI, o);
      seal(pg, R, cw * 0.12 - sf * 0.55, y + sf * 0.3, sf * 1.1, '松泉', 'baiwen');
      seal(pg, R, cw * 0.12 - sf * 0.5, y + sf * 1.6, sf * 1.0, '居士', 'zhuwen');
    }
  }
  _pt('cpl.small', t0); await y('cpl:small'); t0 = performance.now();
  ageing(pg, R, vn, cw, ch, 0.5);
  g.drawImage(pc, cx0, cy0);
  g.fillStyle = 'rgba(92,66,40,0.7)'; g.fillRect(cx0 - 5, cy0 - 5, cw + 10, 3); g.fillRect(cx0 - 5, cy0 + ch + 2, cw + 10, 3); g.fillRect(cx0 - 5, cy0 - 5, 3, ch + 10); g.fillRect(cx0 + cw + 2, cy0 - 5, 3, ch + 10);
  ageing(g, R, vn, W, H, 0.3);
  await y('cpl:age');
  // gold flecks: metallic & glossy in the ORM map
  m.save(); m.scale(0.5, 0.5); m.translate(cx0, cy0);
  for (const pts of flecks) { m.fillStyle = 'rgb(255,100,255)'; m.beginPath(); m.moveTo(...pts[0]); for (const p of pts) m.lineTo(...p); m.closePath(); m.fill(); }
  m.restore();
  await y('cpl:flecks');
  // relief: paper weave + flecks proud + ink slightly raised (sized paper)
  const hc = canvas(W >> 2, H >> 2), hg = hc.getContext('2d', { willReadFrequently: true });
  hg.fillStyle = '#808080'; hg.fillRect(0, 0, hc.width, hc.height);
  hg.globalAlpha = 0.5; hg.drawImage(c, 0, 0, hc.width, hc.height); hg.globalAlpha = 1;
  for (let k = 0; k < 14; k++) { const yy = R() * hc.height; hg.strokeStyle = `rgba(255,255,255,${0.05 + R() * 0.08})`; hg.lineWidth = 1; hg.beginPath(); hg.moveTo(0, yy); hg.lineTo(hc.width, yy + (R() - 0.5) * 3); hg.stroke(); }
  await y('cpl:relief');
  const nrm = normalFromHeight(hc, 0.9); _pt('cpl.age+normal', t0);
  await y('cpl:normal');
  return { map: tex(c, { aniso: 16 }), mr: tex(mr, { srgb: false }), normal: tex(nrm, { srgb: false }), size: [0.29, 1.74] };
}

// ------------------------------------------------------------------ plaque 匾额
/** Black-lacquer board with gilt incised characters. Board 1.70 x 0.60 m. Reads right-to-left. */
export function makePlaque(R, chars = '聽雨堂') {
  const W = 2048, H = Math.round(2048 * 0.60 / 1.70), PPM = W / 1.70;
  const c = canvas(W, H), g = c.getContext('2d', { willReadFrequently: true });
  const mr = canvas(W >> 1, H >> 1), m = mr.getContext('2d', { willReadFrequently: true });
  const bc = canvas(W >> 1, H >> 1), b = bc.getContext('2d', { willReadFrequently: true });
  const vn = makeVN(R);
  // lacquer ground: near-black with warm undertone, worn edges showing brown under-layers
  g.fillStyle = 'rgb(15,13,12)'; g.fillRect(0, 0, W, H);
  g.globalCompositeOperation = 'soft-light'; g.drawImage(noiseCanvas(R, vn, 128, 46, 0.05, 4, 1.4), 0, 0, W, H);
  g.globalCompositeOperation = 'source-over';
  for (const [x0, y0, x1, y1, rw, rh] of [[0, 0, 0, H * 0.07, W, H * 0.07], [0, H, 0, H * 0.93, W, H * 0.07], [0, 0, W * 0.025, 0, W * 0.025, H], [W, 0, W * 0.975, 0, W * 0.025, H]]) {
    const gr = g.createLinearGradient(x0, y0, x1, y1); gr.addColorStop(0, 'rgba(70,34,22,0.55)'); gr.addColorStop(1, 'rgba(70,34,22,0)');
    g.fillStyle = gr; g.fillRect(Math.min(x0, x1, W - rw) * (x0 === W ? 1 : 1), Math.min(y0, y1), rw, rh);
  }
  for (let k = 0; k < 40; k++) { const x = R() * W, y = R() < 0.5 ? R() * H * 0.08 : H - R() * H * 0.08, r = 8 + R() * 40; const gr = g.createRadialGradient(x, y, 0, x, y, r); gr.addColorStop(0, 'rgba(90,40,24,0.35)'); gr.addColorStop(1, 'rgba(90,40,24,0)'); g.fillStyle = gr; g.fillRect(x - r, y - r, 2 * r, 2 * r); }
  g.fillStyle = grainPattern(g, R); g.globalAlpha = 0.25; g.fillRect(0, 0, W, H); g.globalAlpha = 1;
  m.fillStyle = 'rgb(255,70,0)'; m.fillRect(0, 0, mr.width, mr.height);
  b.fillStyle = '#909090'; b.fillRect(0, 0, bc.width, bc.height);
  // crackle lines
  for (let k = 0; k < 55; k++) {
    const y = R() * H; let x = R() * W; const L = 60 + R() * 300; const pts = [[x, y]]; let yy = y;
    for (let s = 0; s < L; s += 8) { x += 8; yy += (R() - 0.5) * 3; pts.push([x, yy]); }
    stroke(g, pts, 0.8, (a) => rgba(40, 30, 24, a), 0.25, 0.5, R);
    b.strokeStyle = 'rgba(0,0,0,0.35)'; b.lineWidth = 0.6; b.beginPath(); pts.forEach((p, i) => (i ? b.lineTo(p[0] / 2, p[1] / 2) : b.moveTo(p[0] / 2, p[1] / 2))); b.stroke();
    m.strokeStyle = 'rgb(235,92,0)'; m.lineWidth = 0.6; m.beginPath(); pts.forEach((p, i) => (i ? m.lineTo(p[0] / 2, p[1] / 2) : m.moveTo(p[0] / 2, p[1] / 2))); m.stroke();
  }
  // main characters (right-to-left), 隸書 written by brush then carved: the carver follows the brush edge, so the
  // mask keeps the pressure swell and wandering contour but no dry-brush or bleed.
  const fs = Math.round(H * 0.66);
  const mask = canvas(W, H), mg = mask.getContext('2d', { willReadFrequently: true });
  const n = chars.length;
  const carveO = { wobble: 0.008, rough: 0.0018, press: 0.016, pressVar: 0.26, dry: 0, bleed: 0, alpha: 1, ink: [255, 255, 255], rot: 0.04, skew: 0.05 };
  for (let i = 0; i < n; i++) {
    const x = W * (0.5 + (((n - 1) / 2) - i) * 0.275), gl = brushGlyph(chars[i], FONT_LI, fs * (1 + (R() - 0.5) * 0.05), R, carveO);
    mg.drawImage(gl.c, x - gl.S / 2, H * 0.52 - gl.S / 2 + (R() - 0.5) * fs * 0.03);
  }
  // inscriptions: 上款 right, 下款 left (vertical, small 楷)
  const sf = Math.round(H * 0.07);
  const smallO = { ...carveO, wobble: 0.015, rough: 0.004, press: 0.025 };
  writeColumn(mg, R, '丙申仲秋', W * 0.935, H * 0.13, sf, sf * 1.06, FONT_KAI, { ...smallO, mode: 'source-over' });
  const y = writeColumn(mg, R, '松泉題', W * 0.062, H * 0.19, sf, sf * 1.06, FONT_KAI, { ...smallO, mode: 'source-over' });
  // gilt fill: gold leaf with leaf seams and worn patches showing red bole
  const gold = canvas(W, H), gg = gold.getContext('2d', { willReadFrequently: true });
  gg.fillStyle = 'rgb(186,140,66)'; gg.fillRect(0, 0, W, H);
  gg.globalCompositeOperation = 'soft-light'; gg.drawImage(noiseCanvas(R, vn, 160, 58, 0.08, 3, 1.2), 0, 0, W, H);
  gg.globalCompositeOperation = 'source-over';
  gg.fillStyle = 'rgba(120,80,30,0.25)';
  for (let i = 0; i < W; i += 96) gg.fillRect(i, 0, 2, H);
  for (let j = 0; j < H; j += 96) gg.fillRect(0, j, W, 2);
  for (let k = 0; k < 70; k++) { const x = R() * W, y = R() * H, r = 3 + R() * R() * 22; gg.fillStyle = `rgba(${120 + R() * 30},${45 + R() * 20},28,${0.6 + R() * 0.4})`; gg.beginPath(); gg.ellipse(x, y, r, r * (0.4 + R() * 0.6), R() * 3, 0, 7); gg.fill(); }
  gg.globalCompositeOperation = 'destination-in'; gg.drawImage(mask, 0, 0);
  g.drawImage(gold, 0, 0);
  // seal on the 下款
  seal(g, R, W * 0.062 - sf * 0.5, y + sf * 0.3, sf * 1.0, '松泉', 'baiwen', 0.75, 'source-over');
  // metal/rough + bump from mask
  m.save(); m.scale(0.5, 0.5);
  const mm = canvas(W, H), mmg = mm.getContext('2d', { willReadFrequently: true });
  mmg.fillStyle = 'rgb(255,165,255)'; mmg.fillRect(0, 0, W, H);   // gold leaf, softly burnished (broad, not mirror glints) mmg.globalCompositeOperation = 'destination-in'; mmg.drawImage(mask, 0, 0);
  m.drawImage(mm, 0, 0); m.restore();
  b.save(); b.scale(0.5, 0.5); b.filter = 'blur(3px)'; b.globalCompositeOperation = 'multiply';
  const inv = canvas(W, H), ig = inv.getContext('2d', { willReadFrequently: true }); ig.fillStyle = '#fff'; ig.fillRect(0, 0, W, H); ig.globalCompositeOperation = 'destination-out'; ig.drawImage(mask, 0, 0);
  ig.globalCompositeOperation = 'destination-over'; ig.fillStyle = '#444'; ig.fillRect(0, 0, W, H);
  b.drawImage(inv, 0, 0); b.restore();
  return { map: tex(c, { aniso: 16 }), mr: tex(mr, { srgb: false }), normal: tex(normalFromHeight(bc, 3.0), { srgb: false }), size: [1.70, 0.60] };
}

// ------------------------------------------------------------------ lantern silk
/** Palace-lantern panel atlas: 3 painted silk panels side by side (each 256x400). */
export function makeLanternPanels(R) {
  const PW = 256, PH = 400, W = PW * 3, H = PH;
  const c = canvas(W, H), g = c.getContext('2d', { willReadFrequently: true });
  const vn = makeVN(R);
  for (let p = 0; p < 3; p++) {
    const x0 = p * PW;
    silkGround(g, R, vn, x0, 0, PW, PH, [240, 226, 196], { scale: 0.01, weave: 0.05, edge: 0.0 });
    g.save(); g.beginPath(); g.rect(x0, 0, PW, PH); g.clip();
    const L = canvas(PW, PH), lg = L.getContext('2d', { willReadFrequently: true }); lg.lineCap = 'round';
    if (p === 0) { // plum branch with red blossoms
      const br = wander(R, PW * 0.22, PH * 0.88, -1.15, PH * 0.72, 4, 0.3, 0);
      stroke(lg, br, (t) => 7 * (1 - t * 0.8), ink, 0.85, 0.4, R);
      for (let k = 0; k < 3; k++) { const s = br[8 + k * 10]; stroke(lg, wander(R, s[0], s[1], -0.2 - R(), PH * 0.25, 3, 0.4, 0), (t) => 3 * (1 - t), ink, 0.8, 0.3, R); }
      for (let k = 0; k < 22; k++) { const s = br[Math.floor(R() * br.length)]; const x = s[0] + (R() - 0.5) * 30, y = s[1] + (R() - 0.5) * 30; for (let q = 0; q < 5; q++) { const a = q * 1.256 + R(); lg.fillStyle = rgba(196, 48, 52, 0.55); lg.beginPath(); lg.arc(x + Math.cos(a) * 4, y + Math.sin(a) * 4, 3.6, 0, 7); lg.fill(); } lg.fillStyle = rgba(230, 180, 60, 0.9); lg.beginPath(); lg.arc(x, y, 1.6, 0, 7); lg.fill(); }
    } else if (p === 1) { // orchid & rock
      const rock = ridge(R, [[PW * 0.2, PH * 0.95], [PW * 0.3, PH * 0.72], [PW * 0.55, PH * 0.70], [PW * 0.7, PH * 0.95]], 0.3, 4);
      massif(lg, R, rock, PH * 0.97, { a0: 0.35, cun: 60, cunA: 0.25, cunLen: 10, lineW: 2.4, lineA: 0.8, dots: 10, band: 8 });
      for (let k = 0; k < 9; k++) { const a = -Math.PI / 2 + (R() - 0.5) * 2.2; stroke(lg, wander(R, PW * 0.5, PH * 0.72, a, PH * (0.3 + R() * 0.3), 4, 0.25, -0.01), (t) => 4 * Math.sin(Math.PI * Math.min(1, t * 1.3 + 0.1)), (al) => rgba(40, 70, 40, al), 0.8, 0.2, R); }
      for (let k = 0; k < 6; k++) { const x = PW * (0.35 + R() * 0.35), y = PH * (0.35 + R() * 0.2); lg.fillStyle = rgba(170, 120, 160, 0.6); lg.beginPath(); lg.ellipse(x, y, 7, 3, R() * 3, 0, 7); lg.fill(); }
    } else { // bamboo
      for (let k = 0; k < 2; k++) { const x = PW * (0.35 + k * 0.3); for (let s = 0; s < 5; s++) stroke(lg, [[x, PH - s * 80 - 4], [x + 2, PH - (s + 1) * 80 + 4]], 6, (al) => rgba(40, 70, 50, al), 0.75, 0.2, R); }
      for (let k = 0; k < 24; k++) {
        const x = PW * (0.3 + R() * 0.45), y = PH * (0.08 + R() * 0.6), a = 0.35 + R() * 2.1, L = 30 + R() * 16;
        const pts = []; for (let q = 0; q <= 6; q++) { const t = q / 6; pts.push([x + Math.cos(a) * L * t, y + Math.sin(a) * L * t + t * t * 4]); }
        stroke(lg, pts, (t) => 7 * Math.sin(Math.PI * Math.min(1, 0.08 + t * 0.95)), (al) => rgba(30, 60, 40, al), 0.72 + R() * 0.2, 0, R);
      }
    }
    g.globalCompositeOperation = 'multiply'; g.drawImage(L, x0, 0); g.globalCompositeOperation = 'source-over';
    // painted red border frame
    g.strokeStyle = rgba(150, 30, 26, 0.85); g.lineWidth = 7; g.strokeRect(x0 + 10, 10, PW - 20, PH - 20);
    g.strokeStyle = rgba(190, 150, 70, 0.8); g.lineWidth = 2; g.strokeRect(x0 + 18, 18, PW - 36, PH - 36);
    g.restore();
  }
  return { map: tex(c, { aniso: 8 }), glow: tex(glowOf(c, 3, 1), { aniso: 8 }) };
}
/** Emissive version of a lantern texture: brighter toward the hidden flame (centre of each panel). */
function glowOf(src, cols, rows) {
  const c = canvas(src.width, src.height), g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(src, 0, 0);
  g.globalCompositeOperation = 'multiply';
  const pw = src.width / cols, ph = src.height / rows;
  for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) {
    const cx = (i + 0.5) * pw, cy = (j + 0.56) * ph;
    const gr = g.createRadialGradient(cx, cy, 0, cx, cy, Math.max(pw, ph) * 0.75);
    gr.addColorStop(0, 'rgb(255,250,240)'); gr.addColorStop(0.55, 'rgb(205,190,170)'); gr.addColorStop(1, 'rgb(120,105,90)');
    g.fillStyle = gr; g.fillRect(i * pw, j * ph, pw, ph);
  }
  return c;
}

/** Porch drum lantern gauze: ivory with red bands and the characters 「聽雨」 front & back. */
export function makeDrumLantern(R) {
  const W = 1024, H = 512, c = canvas(W, H), g = c.getContext('2d', { willReadFrequently: true });
  const vn = makeVN(R);
  silkGround(g, R, vn, 0, 0, W, H, [236, 212, 168], { scale: 0.01, weave: 0.07, edge: 0.0, contrast: 0.5 });
  // bamboo ribs behind the gauze show through as soft dark lines
  for (let i = 0; i < 24; i++) { const x = (i + 0.5) * W / 24; const gr = g.createLinearGradient(x - 6, 0, x + 6, 0); gr.addColorStop(0, 'rgba(90,55,25,0)'); gr.addColorStop(0.5, 'rgba(90,55,25,0.28)'); gr.addColorStop(1, 'rgba(90,55,25,0)'); g.fillStyle = gr; g.fillRect(x - 6, 0, 12, H); }
  for (let j = 1; j < 6; j++) { g.fillStyle = 'rgba(90,55,25,0.14)'; g.fillRect(0, j * H / 6 - 2, W, 4); }
  g.fillStyle = rgba(160, 32, 28, 0.9); g.fillRect(0, 0, W, H * 0.07); g.fillRect(0, H * 0.93, W, H * 0.07);
  // 「聽雨」 brush-written front & back (the gauze is wrapped: u runs around the drum)
  for (const cx of [W * 0.25, W * 0.75]) writeColumn(g, R, '聽雨', cx, H * 0.14, Math.round(H * 0.3), H * 0.36, FONT_KAI, { wobble: 0.014, rough: 0.006, press: 0.024, dry: 0.6, alpha: 0.9, bleed: 0.35 });
  // glow: brighter toward the vertical middle (flame), dimmer at the lacquer bands
  const gc = canvas(W, H), gg = gc.getContext('2d', { willReadFrequently: true }); gg.drawImage(c, 0, 0); gg.globalCompositeOperation = 'multiply';
  const vg = gg.createLinearGradient(0, 0, 0, H); vg.addColorStop(0, 'rgb(110,100,90)'); vg.addColorStop(0.5, 'rgb(255,250,240)'); vg.addColorStop(1, 'rgb(130,115,100)');
  gg.fillStyle = vg; gg.fillRect(0, 0, W, H);
  return { map: tex(c, { aniso: 8 }), glow: tex(gc, { aniso: 8 }) };
}

// ------------------------------------------------------------------ cane seat 藤屉
export function makeCane(R) {
  // 藤屉: hand-woven rattan in the classic open 'six-way' pattern, strands ~5 mm
  const S = 512, c = canvas(S, S), g = c.getContext('2d', { willReadFrequently: true });
  g.fillStyle = 'rgb(58,40,22)'; g.fillRect(0, 0, S, S);           // dark gaps (underside shadow)
  const n = 22, step = S / n, w = step * 0.42;
  const strand = (x0, y0, x1, y1, t) => {
    const gr = g.createLinearGradient(x0 - (y1 - y0) * 0.02, y0, x0 + (y1 - y0) * 0.02, y0 + 1);
    void gr;
    g.strokeStyle = `rgb(${200 * t | 0},${158 * t | 0},${92 * t | 0})`; g.lineWidth = w; g.lineCap = 'butt';
    g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke();
    g.strokeStyle = `rgba(255,236,190,${0.22 * t})`; g.lineWidth = w * 0.25;
    g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke();
  };
  // three directions: horizontal, +60deg, -60deg (wrap by drawing extra)
  for (let k = -n; k < 2 * n; k++) { const y = k * step; strand(-10, y, S + 10, y, 0.85 + R() * 0.2); }
  const t60 = Math.tan(Math.PI / 3);
  for (let k = -2 * n; k < 3 * n; k++) {
    const x = k * step * 1.1547;
    strand(x, -10, x + (S + 20) / t60, S + 10, 0.8 + R() * 0.2);
    strand(x, S + 10, x + (S + 20) / t60, -10, 0.8 + R() * 0.2);
  }
  // wear: darker grime toward the front edge, polish where sitters rest
  for (let k = 0; k < 30; k++) { g.fillStyle = `rgba(40,25,10,${R() * 0.045})`; g.beginPath(); g.arc(R() * S, R() * S, 30 + R() * 80, 0, 7); g.fill(); }
  const t = tex(c, { wrap: true, aniso: 16 });
  const nm = tex(normalFromHeight(c, 3.5, { wrap: true }), { srgb: false, wrap: true });
  return { map: t, normal: nm };
}

// ------------------------------------------------------------------ 大理石 dream stone (table screen)
/** Polished Dali marble: milk-white ground with soft grey-ink veining that reads as misty layered peaks
 *  (the stone is chosen and cut for its picture). Returns { map, orm }. */
export function makeMarble(R) {
  const S = 1024, c = canvas(S, S), g = c.getContext('2d', { willReadFrequently: true });
  const vn = makeVN(R);
  g.fillStyle = 'rgb(206,204,196)'; g.fillRect(0, 0, S, S);
  g.globalCompositeOperation = 'soft-light'; g.drawImage(noiseCanvas(R, vn, 64, 64, 0.08, 4, 0.9), 0, 0, S, S); g.globalCompositeOperation = 'source-over';
  // layered ranges, far (pale) to near (dark), each a soft-edged band fading downward
  const ranges = [[0.42, 0.10, [120, 128, 132], 0.35], [0.56, 0.12, [80, 86, 92], 0.5], [0.70, 0.16, [42, 44, 48], 0.78], [0.86, 0.1, [30, 30, 34], 0.85]];
  for (const [base, amp, col, a] of ranges) {
    const keys = []; for (let i = 0; i <= 8; i++) keys.push([S * (i / 8) * 1.1 - S * 0.05, S * (base - amp * (0.3 + 0.7 * R()) * Math.sin(Math.PI * (i / 8 + R() * 0.2)))]);
    const top = ridge(R, keys, 0.6, 6);
    const L = canvas(S, S), lg = L.getContext('2d', { willReadFrequently: true });
    lg.beginPath(); lg.moveTo(top[0][0], S); for (const p of top) lg.lineTo(p[0], p[1]); lg.lineTo(top[top.length - 1][0], S); lg.closePath(); lg.clip();
    let minY = S; for (const p of top) minY = Math.min(minY, p[1]);
    const gr = lg.createLinearGradient(0, minY, 0, minY + S * 0.22);
    gr.addColorStop(0, rgba(...col, a)); gr.addColorStop(0.35, rgba(...col, a * 0.55)); gr.addColorStop(1, rgba(...col, 0));
    lg.fillStyle = gr; lg.fillRect(0, 0, S, S);
    for (let k = 0; k < 160; k++) { const p = top[Math.floor(R() * top.length)]; stroke(lg, wander(R, p[0], p[1] + 2, Math.PI / 2 + (R() - 0.5) * 0.8, S * (0.02 + R() * 0.06), 3, 0.25, 0.02), 1.2 + R() * 2, (al) => rgba(...col, al), a * 0.25, 0.6, R); }
    g.save(); g.filter = 'blur(2.5px)'; g.drawImage(L, 0, 0); g.restore();
    stroke(g, top, (t) => 1.2 + 1.6 * Math.sin(Math.PI * t), (al) => rgba(...col, al), a * 0.45, 0.4, R);
  }
  // a warm ochre seam and hairline veins
  stroke(g, wander(R, -10, S * 0.62, -0.08, S * 1.1, 6, 0.08, 0), 5, (al) => rgba(170, 130, 80, al), 0.22, 0.6, R);
  for (let k = 0; k < 12; k++) stroke(g, wander(R, R() * S, R() * S, R() * 6, S * (0.1 + R() * 0.3), 4, 0.3, 0), 0.7, (al) => rgba(70, 70, 76, al), 0.18, 0.3, R);
  const o = canvas(256, 256), og = o.getContext('2d', { willReadFrequently: true });
  og.fillStyle = 'rgb(255,34,0)'; og.fillRect(0, 0, 256, 256);
  for (let k = 0; k < 40; k++) { og.fillStyle = `rgba(255,${60 + R() * 40},0,0.5)`; og.fillRect(R() * 256, R() * 256, 1 + R() * 30, 1); }   // fine polishing scratches
  return { map: tex(c, { aniso: 16 }), orm: tex(o, { srgb: false }) };
}

// ------------------------------------------------------------------ blue-and-white glaze 青花
/**
 * Pattern for lathe UVs (u around, v bottom->top). bands: array of {v0, v1, kind}. r3: painted, not clip art —
 * every motif is a brush stroke in deep cobalt (~#1d3f8a) on its own layer, composited twice (a wide, faint
 * under-glaze diffusion halo + the slightly softened stroke), wash fills that pool darker along their edges,
 * 'heaping and piling' (堆積) iron spots — near-black, sunken — clustered on thick strokes and stroke ends,
 * a faintly blue-grey glaze with pooled tone, glaze bubbles / pinholes, and kind 'foot': the unglazed foot ring
 * with a 火石紅 flush where the glaze stops. Returns { map, normal } (normal: orange-peel glaze + pinholes).
 */
export function makeBlueWhite(R, bands, W = 1024, H = 512) {
  const c = canvas(W, H), g = c.getContext('2d', { willReadFrequently: true });
  const vn = makeVN(R);
  // glaze ground: r5 a slightly bluish, never paper-white glaze (albedo ~0.7), a touch deeper where it pooled
  g.fillStyle = 'rgb(198,210,218)'; g.fillRect(0, 0, W, H);
  g.globalCompositeOperation = 'soft-light'; g.drawImage(noiseCanvas(R, vn, 64, 32, 0.12, 3, 0.5), 0, 0, W, H); g.globalCompositeOperation = 'source-over';
  const L = canvas(W, H), lg = L.getContext('2d', { willReadFrequently: true });
  // r5 (detail#20): washes go into their OWN layer, painted opaque and composited once — overlapping petals no
  // longer stack into layered translucent vector shapes; the pigment is then mottled (heaped-and-piled density),
  // bled into the glaze, and spotted with blue-black iron crystals where the brush loaded up
  const Wl = canvas(W, H), wg = Wl.getContext('2d', { willReadFrequently: true });
  const cob = (a) => rgba(14 + R() * 10, 28 + R() * 14, 98 + R() * 22, a);   // r5: deep 苏麻离青-like cobalt
  const wash = (a) => rgba(44 + R() * 12, 78 + R() * 16, 150 + R() * 20, a);
  const Y = (v) => H * (1 - v);
  const heap = [];                                     // candidate points for heaping-and-piling spots
  const brush = (pts, w, a = 0.92, k = 1) => {
    stroke(lg, pts, typeof w === 'function' ? w : (t) => w * (0.75 + 0.35 * Math.sin(Math.PI * Math.min(1, t * 1.1))), cob, a, 0, R);
    const n = pts.length;
    heap.push({ p: pts[0], k: 1.6 * k }, { p: pts[n - 1], k: 1.2 * k });
    for (let i = 2; i < n - 2; i += 3) heap.push({ p: pts[i], k: 0.35 * k * (typeof w === 'number' ? w / 2 : 1) });
  };
  const bez = (p0, p1, p2, p3, n = 14) => {
    const o = [];
    for (let i = 0; i <= n; i++) {
      const t = i / n, u = 1 - t;
      o.push([u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0], u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1]]);
    }
    return o;
  };
  /** closed outline (pts) filled with an uneven wash that pools darker along the outline, then outlined */
  const pool = () => rgba(30 + R() * 8, 56 + R() * 12, 136 + R() * 16, 1);
  const washed = (pts, a = 0.42, line = 1.6, o = {}) => {
    const k = Math.min(1, a / 0.42);                // lighter washes paint a paler blue (same single layer)
    wg.fillStyle = rgba(24 + R() * 10 + (1 - k) * 30, 40 + R() * 12 + (1 - k) * 34, 116 + R() * 18 + (1 - k) * 22, 1);
    wg.beginPath(); pts.forEach((p, i) => (i ? wg.lineTo(p[0], p[1]) : wg.moveTo(p[0], p[1]))); wg.closePath(); wg.fill();
    stroke(wg, pts.concat([pts[0]]), line * 2.6, pool, 1, 0, R);              // pigment pooled along the outline
    // r5: a petal painted in front hides the outlines of the petals behind it (painter's order), so a blossom
    // reads as petals, not as stacked transparent vector shapes
    if (o.occlude) { lg.save(); lg.globalCompositeOperation = 'destination-out'; lg.fillStyle = '#000'; lg.beginPath(); pts.forEach((p, i) => (i ? lg.lineTo(p[0], p[1]) : lg.moveTo(p[0], p[1]))); lg.closePath(); lg.fill(); lg.restore(); }
    brush(pts.concat([pts[0]]), line, 0.9, 0.8);
  };
  const petal = (cx, cy, ang, len, wid) => {
    const ca = Math.cos(ang), sa = Math.sin(ang), P = (x, y) => [cx + x * ca - y * sa, cy + x * sa + y * ca];
    washed([...bez(P(0, -wid * 0.35), P(len * 0.3, -wid * 0.75), P(len * 0.8, -wid * 0.5), P(len, 0), 8), ...bez(P(len, 0), P(len * 0.8, wid * 0.5), P(len * 0.3, wid * 0.75), P(0, wid * 0.35), 8).slice(1)], 0.4, 1.2, { occlude: true });
    brush([P(len * 0.15, 0), P(len * 0.55, wid * 0.04), P(len * 0.8, 0)], 0.7, 0.5, 0.3);   // vein
  };
  const leaf = (x, y, ang, len, wid) => {
    const ca = Math.cos(ang), sa = Math.sin(ang), P = (u, v) => [x + u * ca - v * sa, y + u * sa + v * ca];
    washed([...bez(P(0, 0), P(len * 0.25, -wid), P(len * 0.7, -wid * 0.7), P(len, 0), 8), ...bez(P(len, 0), P(len * 0.7, wid * 0.6), P(len * 0.25, wid * 0.9), P(0, 0), 8).slice(1)], 0.5, 1.0);
  };
  for (const b of bands) {
    const y0 = Y(b.v1), y1 = Y(b.v0), bh = y1 - y0;
    if (b.kind === 'foot') continue;
    const ruled = (y, w) => { const pts = []; for (let x = -8; x <= W + 8; x += 16) pts.push([x, y + (vn(x * 0.02, y) - 0.5) * 1.6]); brush(pts, w, 0.9, 0.5); };
    ruled(y0 + 1.5, 2.0); ruled(y1 - 1.5, 2.0);
    if (b.kind === 'lines') { ruled(y0 + 5.5, 1.2); continue; }
    if (b.kind === 'lotus') { // 缠枝莲 lotus scroll
      const n = b.n || 5;
      for (let k = 0; k < n; k++) {
        const cx = (k + 0.5) * W / n, cy = y0 + bh * 0.5;
        const vine = [];
        for (let s2 = 0; s2 <= 40; s2++) { const t = s2 / 40; vine.push([cx - W / n * 0.5 + t * W / n, cy + Math.sin(t * Math.PI * 2 + k) * bh * 0.32]); }
        brush(vine, (t) => 2.4 + 0.8 * Math.sin(t * 9 + k), 0.92, 1.2);
        for (let q = 0; q < 10; q++) {
          const p = vine[3 + q * 3]; const a = (q % 2 ? -1 : 1) * (0.7 + R() * 0.5);
          brush(wander(R, p[0], p[1], a + (q % 2 ? 0 : Math.PI), bh * (0.1 + R() * 0.1), 2, 0.9, 0), (t) => 1.6 * (1 - t) + 0.4, 0.85, 0.5);   // tendril
          leaf(p[0], p[1], -a + (q % 2 ? Math.PI : 0), bh * (0.14 + R() * 0.05), bh * 0.05);
        }
        // the blossom: two rows of outlined, washed petals over a cupped calyx
        const r = bh * 0.25;
        // back to front: the outer petals first, the centre petal last (it overlaps its neighbours)
        for (const q of [0, 6, 1, 5, 2, 4, 3]) { const a = -Math.PI / 2 + (q - 3) * 0.42 + (R() - 0.5) * 0.08; petal(cx, cy + r * 0.25, a, r * (q === 3 ? 1.05 : 0.95), r * 0.42); }
        for (const q of [0, 3, 1, 2]) { const a = -Math.PI / 2 + (q - 1.5) * 0.55; petal(cx, cy + r * 0.3, a, r * 0.62, r * 0.3); }
        washed(bez([cx - r * 0.5, cy + r * 0.32], [cx - r * 0.3, cy + r * 0.6], [cx + r * 0.3, cy + r * 0.6], [cx + r * 0.5, cy + r * 0.32], 10), 0.55, 1.4);
      }
    } else if (b.kind === 'petals') { // 莲瓣 lotus panels, double outline, washed inner panel
      const n = b.n || 10;
      for (let k = 0; k < n; k++) {
        const x0 = k * W / n, x1 = (k + 1) * W / n, xm = (x0 + x1) / 2;
        brush([...bez([x0 + 3, y1 - 3], [x0 + 3, y0 + bh * 0.3], [xm - 6, y0 + 4], [xm, y0 + 3]), ...bez([xm, y0 + 3], [xm + 6, y0 + 4], [x1 - 3, y0 + bh * 0.3], [x1 - 3, y1 - 3]).slice(1)], 2.0, 0.92, 1);
        const ix0 = x0 + 9, ix1 = x1 - 9, iy0 = y0 + bh * 0.22;
        washed([...bez([ix0, y1 - 4], [ix0, iy0 + bh * 0.2], [xm - 4, iy0], [xm, iy0]), ...bez([xm, iy0], [xm + 4, iy0], [ix1, iy0 + bh * 0.2], [ix1, y1 - 4]).slice(1)], 0.38, 1.3);
      }
    } else if (b.kind === 'ruyi') { // 如意云头 collar
      const n = b.n || 6;
      for (let k = 0; k < n; k++) {
        const xm = (k + 0.5) * W / n, hw = W / n * 0.45;
        washed([...bez([xm - hw, y0 + 2], [xm - hw, y0 + bh * 0.6], [xm - hw * 0.4, y0 + bh * 0.5], [xm - hw * 0.25, y0 + bh * 0.75], 8),
          ...bez([xm - hw * 0.25, y0 + bh * 0.75], [xm - hw * 0.15, y1 - 2], [xm + hw * 0.15, y1 - 2], [xm + hw * 0.25, y0 + bh * 0.75], 8).slice(1),
          ...bez([xm + hw * 0.25, y0 + bh * 0.75], [xm + hw * 0.4, y0 + bh * 0.5], [xm + hw, y0 + bh * 0.6], [xm + hw, y0 + 2], 8).slice(1)], 0.36, 1.6);
      }
    } else if (b.kind === 'leaves') { // 蕉叶 banana leaves: outline, midrib, one washed half
      const n = b.n || 12;
      for (let k = 0; k < n; k++) {
        const xm = (k + 0.5) * W / n, hw = W / n * 0.42;
        const left = bez([xm - hw, y1 - 2], [xm - hw * 0.8, y0 + bh * 0.45], [xm - hw * 0.2, y0 + bh * 0.1], [xm, y0 + 3], 10);
        const right = bez([xm, y0 + 3], [xm + hw * 0.2, y0 + bh * 0.1], [xm + hw * 0.8, y0 + bh * 0.45], [xm + hw, y1 - 2], 10);
        brush(left, 1.7); brush(right, 1.7); brush([[xm, y1 - 2], [xm + 0.5, y0 + bh * 0.5], [xm, y0 + 6]], 1.4, 0.9, 0.6);
        washed([...right, [xm, y1 - 2]], 0.34, 0.6);
      }
    } else if (b.kind === 'waves') {
      for (let k = 0; k < 3; k++) {
        const pts = [];
        for (let x = -6; x <= W + 6; x += 6) pts.push([x, y0 + bh * (0.3 + k * 0.22) + Math.sin(x * 0.05 + k) * bh * 0.08]);
        brush(pts, 1.4, 0.85, 0.4);
      }
    }
  }
  // pigment density: two periodic-in-u alpha masks (fine 'heaped' mottle ~1 mm, broad loading ~1 cm) cut into both layers
  const mask = (mw, mh, freq, lo, hi) => {
    const mc = canvas(mw, mh), mg2 = mc.getContext('2d', { willReadFrequently: true }), img = mg2.createImageData(mw, mh), d = img.data;
    const ox = R() * 100, oy = R() * 100;
    for (let j = 0; j < mh; j++) for (let i = 0; i < mw; i++) {
      const t = i / mw, n = vn.fbm(i * freq + ox, j * freq + oy, 3) * (1 - t) + vn.fbm((i - mw) * freq + ox, j * freq + oy, 3) * t;
      d[(j * mw + i) * 4 + 3] = clamp(lo + (hi - lo) * (n - 0.2) / 0.6, 0, 1) * 255;
    }
    mg2.putImageData(img, 0, 0); return mc;
  };
  for (const [lay, lo] of [[Wl, 0.58], [L, 0.72]]) {
    const lc = lay.getContext('2d', { willReadFrequently: true });
    lc.globalCompositeOperation = 'destination-in';
    lc.drawImage(mask(Math.round(W / 4), Math.round(H / 4), 0.55, lo, 1.0), 0, 0, W, H);
    lc.drawImage(mask(Math.round(W / 24), Math.round(H / 24), 0.5, 0.7, 1.0), 0, 0, W, H);
    lc.globalCompositeOperation = 'source-over';
  }
  // composite: the cobalt bleeds into the glaze (soft halo), then the wash (one alpha), then the softened strokes
  g.save(); g.filter = 'blur(3.2px)'; g.globalAlpha = 0.3; g.drawImage(Wl, 0, 0); g.drawImage(L, 0, 0); g.restore();
  g.save(); g.filter = 'blur(1.1px)'; g.globalAlpha = 0.92; g.drawImage(Wl, 0, 0); g.restore();
  g.save(); g.filter = 'blur(0.8px)'; g.globalAlpha = 0.95; g.drawImage(L, 0, 0); g.restore();
  // height: orange-peel glaze + sunken heaping spots + pinholes
  const h = canvas(W, H), hg = h.getContext('2d', { willReadFrequently: true });
  hg.fillStyle = 'rgb(128,128,128)'; hg.fillRect(0, 0, W, H);
  hg.drawImage(noiseCanvas(R, vn, Math.round(W / 3), Math.round(H / 3), 1.0, 2, 0.35), 0, 0, W, H);
  // heaping-and-piling: dark, slightly sunken iron spots clustered on thick strokes / stroke ends
  g.save(); g.filter = 'blur(0.7px)';
  const nh = Math.round(heap.length * 0.4);
  for (let i = 0; i < nh; i++) {
    const s2 = heap[Math.floor(R() * heap.length)];
    if (R() > Math.min(1, 0.3 + 0.5 * s2.k)) continue;
    const cl = 1 + Math.floor(R() * 4 * s2.k);
    for (let q = 0; q < cl; q++) {
      const x = s2.p[0] + (R() - 0.5) * 5, y = s2.p[1] + (R() - 0.5) * 5, r = 0.5 + R() * 1.9 * Math.min(1.4, s2.k);
      g.fillStyle = rgba(8 + R() * 8, 10 + R() * 8, 30 + R() * 14, 0.6 + R() * 0.35); g.beginPath(); g.ellipse(x, y, r, r * (0.6 + 0.4 * R()), R() * 3, 0, Math.PI * 2); g.fill();
      hg.fillStyle = 'rgba(70,70,70,0.6)'; hg.beginPath(); hg.arc(x, y, r, 0, Math.PI * 2); hg.fill();
    }
  }
  g.restore();
  // fine glaze bubbles (the glaze is not glass-clear): a soft stipple, slightly lighter rims, darker cores
  for (let i = 0; i < 2200; i++) {
    const x = R() * W, y = R() * H, r = 0.35 + R() * 0.6;
    g.fillStyle = 'rgba(236,242,246,0.16)'; g.beginPath(); g.arc(x, y, r + 0.4, 0, 7); g.fill();
    g.fillStyle = 'rgba(120,130,142,0.14)'; g.beginPath(); g.arc(x, y, r * 0.5, 0, 7); g.fill();
    if (i % 3 === 0) { hg.fillStyle = 'rgba(100,100,100,0.5)'; hg.beginPath(); hg.arc(x, y, r, 0, 7); hg.fill(); }
  }
  // glaze bubbles & pinholes (tiny pits with a pale rim), kiln specks
  for (let i = 0; i < 260; i++) {
    const x = R() * W, y = R() * H, r = 0.5 + R() * 0.8;
    g.fillStyle = 'rgba(250,252,250,0.35)'; g.beginPath(); g.arc(x, y, r + 0.6, 0, 7); g.fill();
    g.fillStyle = 'rgba(90,96,100,0.45)'; g.beginPath(); g.arc(x, y, r * 0.6, 0, 7); g.fill();
    hg.fillStyle = 'rgba(30,30,30,0.85)'; hg.beginPath(); hg.arc(x, y, r, 0, 7); hg.fill();
  }
  for (let i = 0; i < 300; i++) { g.fillStyle = R() < 0.5 ? rgba(110, 100, 84, R() * 0.22) : rgba(58, 66, 88, R() * 0.22); g.fillRect(R() * W, R() * H, 1, 1); }
  // unglazed foot ring with the 火石紅 flush at the glaze line
  for (const b of bands) {
    if (b.kind !== 'foot') continue;
    const y0 = Y(b.v1), y1 = Y(b.v0);
    g.fillStyle = 'rgb(206,190,166)'; g.fillRect(0, y0, W, y1 - y0);
    g.globalCompositeOperation = 'multiply'; g.drawImage(noiseCanvas(R, vn, 128, 16, 0.5, 3, 0.6), 0, y0, W, y1 - y0); g.globalCompositeOperation = 'source-over';
    const gr = g.createLinearGradient(0, y0 - 2, 0, y0 + 10);
    gr.addColorStop(0, 'rgba(178,104,62,0.0)'); gr.addColorStop(0.25, 'rgba(178,104,62,0.75)'); gr.addColorStop(1, 'rgba(178,104,62,0)');
    g.fillStyle = gr; g.fillRect(0, y0 - 2, W, 12);
    hg.fillStyle = 'rgb(118,118,118)'; hg.fillRect(0, y0, W, y1 - y0);
    hg.drawImage(noiseCanvas(R, vn, 256, 32, 2.0, 2, 1.0), 0, y0, W, y1 - y0);
  }
  return { map: tex(c, { aniso: 8 }), normal: tex(normalFromHeight(h, 1.1, { wrap: true }), { srgb: false }) };
}

/** Generic seamless wood-carving alpha pattern? (kept simple) — leaf texture for plants. */
export function makeLeafTex(R, col = [52, 82, 40]) {
  const W = 64, H = 256, c = canvas(W, H), g = c.getContext('2d', { willReadFrequently: true });
  const gr = g.createLinearGradient(0, 0, W, 0);
  gr.addColorStop(0, rgba(col[0] * 0.75, col[1] * 0.75, col[2] * 0.75, 1)); gr.addColorStop(0.5, rgba(col[0] * 1.15, col[1] * 1.15, col[2] * 1.1, 1)); gr.addColorStop(1, rgba(col[0] * 0.75, col[1] * 0.75, col[2] * 0.75, 1));
  g.fillStyle = gr; g.fillRect(0, 0, W, H);
  g.fillStyle = 'rgba(200,220,150,0.35)'; g.fillRect(W / 2 - 1, 0, 2, H);
  for (let i = 0; i < 30; i++) { g.fillStyle = `rgba(255,255,220,${R() * 0.06})`; g.fillRect(0, R() * H, W, 1); }
  // brown dry tips
  const tg = g.createLinearGradient(0, 0, 0, H * 0.12); tg.addColorStop(0, 'rgba(120,95,50,0.9)'); tg.addColorStop(1, 'rgba(120,95,50,0)');
  g.fillStyle = tg; g.fillRect(0, 0, W, H * 0.12);
  return tex(c, { aniso: 4 });
}

// ------------------------------------------------------------------ candle flame emission (v: base 0 -> tip 1)
let _flame = null;
export function flameGradient() {
  if (_flame) return _flame;
  const c = canvas(4, 128), g = c.getContext('2d', { willReadFrequently: true });
  const gr = g.createLinearGradient(0, 128, 0, 0);       // canvas bottom = flame base (v = 0)
  gr.addColorStop(0.0, 'rgb(40,55,150)'); gr.addColorStop(0.1, 'rgb(90,110,210)'); gr.addColorStop(0.22, 'rgb(255,214,150)');
  gr.addColorStop(0.45, 'rgb(255,240,205)'); gr.addColorStop(0.7, 'rgb(255,178,80)'); gr.addColorStop(0.9, 'rgb(215,90,26)'); gr.addColorStop(1.0, 'rgb(120,36,10)');
  g.fillStyle = gr; g.fillRect(0, 0, 4, 128);
  return (_flame = tex(c, { aniso: 1 }));
}

// ------------------------------------------------------------------ 宋錦 brocade (cushions, handscroll wrapper)
/** Seamless 球路 (interlocking roundels) brocade: muted 石青 ground, aged gold-thread rings, small four-petal
 *  flowers in pale blue / faded vermilion, a 2/1 twill weave over everything. Returns { map, normal }. */
export function makeBrocade(R) {
  // r5 (detail#20): the motif is drawn as a DESIGN, then WOVEN: every 2-px weft row shows the design as 4-px floats
  // (staggered half a float per row), each float shaded like a raised thread, the ground as a 2/1 twill; old silk is
  // faded in soft patches (muted, slightly desaturated), so it reads as 锦 brocade, not a printed vector pattern.
  const S = 512, dc = canvas(S, S), g = dc.getContext('2d', { willReadFrequently: true });
  g.fillStyle = 'rgb(34,50,58)'; g.fillRect(0, 0, S, S);
  const cell = S / 4, rr = cell * 0.62;
  const wrapDraw = (fn) => { for (const ox of [-S, 0, S]) for (const oy of [-S, 0, S]) { g.save(); g.translate(ox, oy); fn(); g.restore(); } };
  // rings: two offset grids so they interlock
  wrapDraw(() => {
    for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) for (const [dx, dy] of [[0, 0], [0.5, 0.5]]) {
      const x = (i + dx) * cell, y = (j + dy) * cell;
      g.strokeStyle = 'rgba(150,121,76,0.92)'; g.lineWidth = cell * 0.075; g.beginPath(); g.arc(x, y, rr, 0, Math.PI * 2); g.stroke();
      g.strokeStyle = 'rgba(104,84,52,0.7)'; g.lineWidth = cell * 0.018; g.beginPath(); g.arc(x, y, rr - cell * 0.05, 0, Math.PI * 2); g.stroke();
    }
  });
  // flowers at ring centres, small diamonds where rings cross
  wrapDraw(() => {
    for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) for (const [dx, dy, kind] of [[0, 0, 0], [0.5, 0.5, 1]]) {
      const x = (i + dx) * cell, y = (j + dy) * cell, pr = cell * 0.13;
      for (let q = 0; q < 4; q++) {
        const a = q * Math.PI / 2 + Math.PI / 4;
        g.fillStyle = kind ? 'rgba(176,170,148,0.95)' : 'rgba(138,76,60,0.9)';
        g.beginPath(); g.ellipse(x + Math.cos(a) * pr, y + Math.sin(a) * pr, pr * 0.85, pr * 0.55, a, 0, Math.PI * 2); g.fill();
      }
      g.fillStyle = 'rgba(168,138,86,1)'; g.beginPath(); g.arc(x, y, pr * 0.45, 0, Math.PI * 2); g.fill();
      const mx = x + cell * 0.5, my = y;
      g.fillStyle = 'rgba(118,136,132,0.8)'; g.beginPath(); g.moveTo(mx, my - cell * 0.07); g.lineTo(mx + cell * 0.05, my); g.lineTo(mx, my + cell * 0.07); g.lineTo(mx - cell * 0.05, my); g.closePath(); g.fill();
    }
  });
  // ---- weave the design (tileable: float length 4 and row height 2 divide S; the fade field is a periodic sum)
  const D = g.getImageData(0, 0, S, S).data;
  const c = canvas(S, S), cg = c.getContext('2d', { willReadFrequently: true }), img = cg.createImageData(S, S), O = img.data;
  const h = canvas(S, S), hg = h.getContext('2d', { willReadFrequently: true }), himg = hg.createImageData(S, S), HO = himg.data;
  const ph = Array.from({ length: 6 }, () => R() * 6.283);
  const fade = (x, y) => 0.5 + 0.22 * Math.sin(6.283 * (x + 2 * y) / S + ph[0]) + 0.16 * Math.sin(6.283 * (3 * x - y) / S + ph[1])
    + 0.1 * Math.sin(6.283 * (2 * x + 5 * y) / S + ph[2]) + 0.06 * Math.sin(6.283 * (7 * x + 3 * y) / S + ph[3]);
  const hsh = (a, b) => { let n = (a * 374761393 + b * 668265263) | 0; n = Math.imul(n ^ (n >>> 13), 1274126177); return ((n ^ (n >>> 16)) >>> 0) / 4294967296; };
  const GND = [34, 50, 58];
  for (let y = 0; y < S; y++) {
    const row = y >> 1, sh = (row & 1) * 2, bottom = y & 1;
    for (let x = 0; x < S; x++) {
      const fi = Math.floor((x + sh) / 4), fx = (x + sh) & 3;
      const xc = ((fi * 4 - sh + 2) % S + S) % S, yc = (row * 2) % S;
      const k = (yc * S + xc) * 4;
      let r = D[k], gg = D[k + 1], b = D[k + 2];
      const ground = Math.abs(r - GND[0]) + Math.abs(gg - GND[1]) + Math.abs(b - GND[2]) < 24;
      let s, hgt;
      if (ground) {   // 2/1 twill ground: diagonal ribs
        const tw = (x + y) % 3; s = tw === 0 ? 0.9 : 1.03; hgt = tw === 0 ? 0.42 : 0.6;
      } else {        // supplementary-weft float: raised, brighter in the middle of the float
        s = [0.86, 1.05, 1.07, 0.9][fx]; hgt = [0.62, 0.86, 0.88, 0.66][fx];
      }
      s *= (bottom ? 0.93 : 1.0) * (0.95 + 0.1 * hsh(fi, row));
      if (bottom) hgt -= 0.12;
      // faded old silk: soft patches drift toward a warm grey, overall a little desaturated
      const f = Math.min(1, Math.max(0, fade(x, y))) * 0.32 + 0.12;
      const L = 0.3 * r + 0.55 * gg + 0.15 * b;
      r = (r + (L * 1.06 + 8 - r) * f) * s; gg = (gg + (L * 1.0 + 6 - gg) * f) * s; b = (b + (L * 0.9 + 2 - b) * f) * s;
      const o = (y * S + x) * 4;
      O[o] = Math.min(255, r); O[o + 1] = Math.min(255, gg); O[o + 2] = Math.min(255, b); O[o + 3] = 255;
      const hv = Math.min(255, Math.max(0, hgt * 255)); HO[o] = HO[o + 1] = HO[o + 2] = hv; HO[o + 3] = 255;
    }
  }
  cg.putImageData(img, 0, 0); hg.putImageData(himg, 0, 0);
  const map = tex(c, { wrap: true, aniso: 16 });
  const normal = tex(normalFromHeight(h, 1.4, { wrap: true }), { srgb: false, wrap: true });
  return { map, normal };
}

/**
 * r3b: an old corner cobweb (atlas). Region x 0..0.86: the web sheet in (v across, u out from the apex) space —
 * apex at the top row (u = 0, data row 0), ~11 wavy radial threads fanning out, sagging cross threads between
 * neighbours (irregular, some broken), a dense dusty tangle near the apex, dust beads along the threads. Region
 * x 0.88..1: a single hanging dusty strand (u 0 = attachment). Returned as a DataTexture with a CONSTANT colour in
 * RGB and the coverage in A (no premultiplied-alpha black fringes in the mips).
 */
export function makeCobweb(R, N = 1024) {
  const c = canvas(N, N), g = c.getContext('2d', { willReadFrequently: true });
  const WX = N * 0.86;
  g.lineCap = 'round';
  const line = (pts, w, a) => { g.strokeStyle = `rgba(255,255,255,${a})`; g.lineWidth = w; g.beginPath(); g.moveTo(pts[0][0], pts[0][1]); for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]); g.stroke(); };
  // radials: v positions (irregular), each a slightly wavy polyline from the apex region to the rim
  const nR = 11, rad = [];
  for (let i = 0; i < nR; i++) {
    const v = (i + 0.15 + R() * 0.7) / nR, pts = [];
    const ph = R() * 6, amp = 4 + R() * 8;
    for (let k = 0; k <= 24; k++) { const u = k / 24; pts.push([v * WX + Math.sin(u * 5 + ph) * amp * u, u * (N - 4) + 2]); }
    rad.push(pts);
    if (R() < 0.85) line(pts, 2.6 + R() * 1.4, 0.6 + R() * 0.3);
  }
  // cross threads: sagging (toward +u = down-out) curves between neighbouring radials at increasing u
  const at = (pts, u) => pts[Math.min(24, Math.max(0, Math.round(u * 24)))];
  for (let i = 0; i < nR - 1; i++) {
    let u = 0.08 + R() * 0.05;
    while (u < 0.97) {
      if (R() < 0.82) {
        const a = at(rad[i], u), b = at(rad[i + 1], u + (R() - 0.5) * 0.05), sag = 6 + R() * 22 * (0.3 + u);
        const pts = []; for (let k = 0; k <= 10; k++) { const t = k / 10; pts.push([lerp(a[0], b[0], t), lerp(a[1], b[1], t) + sag * 4 * t * (1 - t)]); }
        line(pts, 2.4 + R() * 1.8, 0.55 + R() * 0.35);
      }
      u += 0.035 + R() * 0.07 + u * 0.05;
    }
  }
  // dense dusty tangle and grime near the apex (house cobwebs fill the corner first)
  for (let k = 0; k < 260; k++) {
    const u0 = Math.pow(R(), 1.8) * 0.5, v0 = R();
    const x0 = v0 * WX, y0 = u0 * N, ang = R() * 6.28, L = 10 + R() * 60 * (1 - u0);
    line([[x0, y0], [x0 + Math.cos(ang) * L, y0 + Math.sin(ang) * L]], 1.6 + R() * 1.4, 0.3 + R() * 0.4);
  }
  // dust: soft clumps (dense at the apex) and beads on the threads
  for (let k = 0; k < 1400; k++) {
    const u0 = Math.pow(R(), 2.0), x = R() * WX, y = u0 * N, r = 1.2 + R() * (u0 < 0.25 ? 9 : 3);
    g.fillStyle = `rgba(255,255,255,${(0.1 + R() * 0.3) * (1 - u0 * 0.7)})`;
    g.beginPath(); g.ellipse(x, y, r, r * (0.5 + R() * 0.5), R() * 3, 0, Math.PI * 2); g.fill();
  }
  { const gr = g.createRadialGradient(WX * 0.5, 0, 0, WX * 0.5, 0, N * 0.42); gr.addColorStop(0, 'rgba(255,255,255,0.75)'); gr.addColorStop(0.5, 'rgba(255,255,255,0.3)'); gr.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = gr; g.fillRect(0, 0, WX, N * 0.4); }
  // hanging strand (x 0.88..1): a sagging thread with dust clumps, broken end
  { const cx = N * 0.94; const pts = []; for (let k = 0; k <= 30; k++) { const u = k / 30; pts.push([cx + Math.sin(u * 7 + 1) * 6 * u, u * N * 0.96 + 2]); } line(pts, 3.2, 0.8);
    for (let k = 0; k < 40; k++) { const u = R(), p = pts[Math.round(u * 30)], r = 2 + R() * 5; g.fillStyle = `rgba(255,255,255,${0.3 + R() * 0.4})`; g.beginPath(); g.ellipse(p[0] + (R() - 0.5) * 3, p[1], r * 0.8, r * (1 + R()), 0, 0, Math.PI * 2); g.fill(); } }
  // -> data texture: constant dusty-silk colour (slightly darker / browner where dust is thick), coverage in A
  const src = g.getImageData(0, 0, N, N).data, out = new Uint8Array(N * N * 4);
  for (let i = 0; i < N * N; i++) {
    const a = src[i * 4 + 3] / 255;
    const dusty = Math.min(1, a * 1.4);
    out[i * 4] = 196 - 30 * dusty; out[i * 4 + 1] = 192 - 32 * dusty; out[i * 4 + 2] = 184 - 38 * dusty;
    out[i * 4 + 3] = Math.min(255, Math.round(a * 255));
  }
  const t = new THREE.DataTexture(out, N, N, THREE.RGBAFormat);
  t.colorSpace = THREE.SRGBColorSpace; t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.anisotropy = 8;
  t.needsUpdate = true;
  return { map: t, webU: [0, 0.86], strandU: [0.88, 1] };
}

/** r3b: dry fallen-leaf texture (u along the leaf, v across): ochre-brown, blotchy, darker margin, pale midrib and
 *  lateral veins, a few dark fungal spots. Shared by every blown-in leaf (per-leaf tone comes from aWear). */
export function makeDryLeaf(R) {
  const W = 256, H = 128, c = canvas(W, H), g = c.getContext('2d', { willReadFrequently: true });
  g.fillStyle = 'rgb(124,84,46)'; g.fillRect(0, 0, W, H);
  const cols = [[150, 106, 54], [100, 64, 34], [86, 60, 38], [146, 116, 64], [118, 92, 52]];
  for (let k = 0; k < 220; k++) {
    const cc = cols[(R() * cols.length) | 0];
    g.fillStyle = rgba(cc[0], cc[1], cc[2], 0.12 + R() * 0.25);
    g.beginPath(); g.ellipse(R() * W, R() * H, 4 + R() * 28, 3 + R() * 14, R() * 3, 0, Math.PI * 2); g.fill();
  }
  for (const [y0, y1] of [[0, H * 0.22], [H, H * 0.78]]) {
    const gr = g.createLinearGradient(0, y0, 0, y1); gr.addColorStop(0, 'rgba(60,38,22,0.75)'); gr.addColorStop(1, 'rgba(60,38,22,0)');
    g.fillStyle = gr; g.fillRect(0, Math.min(y0, y1), W, Math.abs(y1 - y0));
  }
  g.strokeStyle = 'rgba(196,160,104,0.7)'; g.lineWidth = 3; g.beginPath(); g.moveTo(0, H / 2); g.lineTo(W, H / 2); g.stroke();
  g.lineWidth = 1.4;
  for (let i = 1; i < 9; i++) {
    const x = (i / 9) * W * 0.95;
    for (const s of [-1, 1]) {
      g.strokeStyle = `rgba(186,150,96,${0.3 + R() * 0.25})`;
      g.beginPath(); g.moveTo(x, H / 2); g.quadraticCurveTo(x + 14, H / 2 + s * H * 0.22, x + 30 + R() * 10, H / 2 + s * H * 0.44); g.stroke();
    }
  }
  for (let k = 0; k < 14; k++) { g.fillStyle = rgba(48, 32, 20, 0.5 + R() * 0.3); g.beginPath(); g.ellipse(R() * W, H * 0.25 + R() * H * 0.5, 1 + R() * 3, 1 + R() * 2.5, 0, 0, Math.PI * 2); g.fill(); }
  return tex(c, { aniso: 8 });
}
