// Canvas-generated textures for the walls module (tiles, 砖细 dressed brick, plaques & calligraphy,
// 望砖 roof boards, 书条石 stone tablet, streak decals). All tileable where they need to be.
import * as THREE from 'three';
import { rng } from '../../core/util.js';

const FONT_KAI = '"STKaiti","KaiTi","Kaiti SC",serif';
const FONT_LI = '"LiSu","STKaiti","KaiTi",serif';
// NB: STXingkai / STLiti have NO traditional glyphs on this system (they fall back per glyph) — use 楷/隶 only.
const FONT_XING = '"STKaiti","KaiTi",serif';

export async function ensureFonts() {
  if (typeof document === 'undefined' || !document.fonts) return;
  const fams = ['LiSu', 'STKaiti', 'KaiTi'];
  try { await Promise.race([Promise.all(fams.map((f) => document.fonts.load(`64px "${f}"`, '別有洞天聽松涉趣'))), new Promise((r) => setTimeout(r, 400))]); } catch (e) { /* ignore */ }
}

function canvas(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }

/** sample ctx.noiseTexture data (tileable, 256) — channel k (0..3), coords in texels (wraps) */
function noiseSampler(noiseTex) {
  const d = noiseTex.image.data, S = noiseTex.image.width;
  return (x, y, k = 0) => {
    const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi;
    const g = (a, b) => d[((((b % S) + S) % S) * S + (((a % S) + S) % S)) * 4 + k] / 255;
    const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
    return (g(xi, yi) * (1 - sx) + g(xi + 1, yi) * sx) * (1 - sy) + (g(xi, yi + 1) * (1 - sx) + g(xi + 1, yi + 1) * sx) * sy;
  };
}

/** height (Float32, w*h, row 0 = top of canvas) -> normal-map canvas (OpenGL +Y, flipY texture) */
function normalCanvas(hgt, w, h, k, wrap = true) {
  const c = canvas(w, h), g = c.getContext('2d', { willReadFrequently: true }), img = g.createImageData(w, h), D = img.data;
  const H = (x, y) => {
    if (wrap) { x = (x + w) % w; y = (y + h) % h; } else { x = Math.max(0, Math.min(w - 1, x)); y = Math.max(0, Math.min(h - 1, y)); }
    return hgt[y * w + x];
  };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const nx = -(H(x + 1, y) - H(x - 1, y)) * k, ny = (H(x, y + 1) - H(x, y - 1)) * k;
    const l = Math.hypot(nx, ny, 1), i = (y * w + x) * 4;
    D[i] = (nx / l * 0.5 + 0.5) * 255; D[i + 1] = (ny / l * 0.5 + 0.5) * 255; D[i + 2] = (1 / l * 0.5 + 0.5) * 255; D[i + 3] = 255;
  }
  g.putImageData(img, 0, 0); return c;
}
function grayCanvas(vals, w, h) {
  const c = canvas(w, h), g = c.getContext('2d', { willReadFrequently: true }), img = g.createImageData(w, h), D = img.data;
  for (let i = 0; i < w * h; i++) { const v = Math.max(0, Math.min(255, vals[i] * 255)); D[i * 4] = D[i * 4 + 1] = D[i * 4 + 2] = v; D[i * 4 + 3] = 255; }
  g.putImageData(img, 0, 0); return c;
}
function tex(c, srgb, renderer, repeat) {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter;
  if (repeat) t.repeat.set(repeat[0], repeat[1]);
  t.needsUpdate = true;
  return t;
}
/** r3b: roughness (G, also R/B) + normalised height in ALPHA (library ORM convention: POM reads roughnessMap.a).
 *  DataTexture (no canvas premultiplication); rows flipped so it matches the flipY canvas maps. */
function ormTex(rough, hgt, w, h, renderer, repeat) {
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < w * h; i++) { const v = hgt[i]; if (v < lo) lo = v; if (v > hi) hi = v; }
  const k = 1 / Math.max(1e-6, hi - lo), d = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, o = ((h - 1 - y) * w + x) * 4;
    const r = Math.max(0, Math.min(255, rough[i] * 255));
    d[o] = 255; d[o + 1] = r; d[o + 2] = 0; d[o + 3] = Math.max(0, Math.min(255, (hgt[i] - lo) * k * 255));
  }
  const t = new THREE.DataTexture(d, w, h, THREE.RGBAFormat);
  t.colorSpace = THREE.NoColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter;
  if (repeat) t.repeat.set(repeat[0], repeat[1]);
  t.needsUpdate = true;
  return t;
}
/** blur a Float32 field (separable box, wrap) */
function blur(f, w, h, r, wrap = true) {
  if (r <= 0) return f;
  const o = new Float32Array(w * h), t = new Float32Array(w * h);
  const W = (x) => (wrap ? (x + w) % w : Math.max(0, Math.min(w - 1, x))), Hh = (y) => (wrap ? (y + h) % h : Math.max(0, Math.min(h - 1, y)));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let s = 0; for (let k = -r; k <= r; k++) s += f[y * w + W(x + k)]; t[y * w + x] = s / (2 * r + 1); }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let s = 0; for (let k = -r; k <= r; k++) s += t[Hh(y + k) * w + x]; o[y * w + x] = s / (2 * r + 1); }
  return o;
}
/** read alpha (or red) of a canvas into Float32 0..1 */
function readMask(c, ch = 3) {
  const d = c.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, c.width, c.height).data, o = new Float32Array(c.width * c.height);
  for (let i = 0; i < o.length; i++) o[i] = d[i * 4 + ch] / 255;
  return o;
}

// ------------------------------------------------------------------------------------- tiles
/** 蝴蝶瓦 tile surface: 0.5 m (u) x 0.6 m (v), 8 overlapping courses along v (0.075 m exposed each). */
export function makeTileTextures(ctx) {
  const W = 256, H = 320, U = 0.5, V = 0.6, NC = 8;
  const N = noiseSampler(ctx.noiseTexture), r = rng(91);
  const col = new Uint8ClampedArray(W * H * 4), hgt = new Float32Array(W * H), rough = new Float32Array(W * H);
  const tint = []; for (let c = 0; c < NC; c++) for (let b = 0; b < 2; b++) tint.push(0.86 + 0.24 * r());
  const lich = []; for (let i = 0; i < 26; i++) lich.push([r() * W, r() * H, 3 + r() * 9, r()]);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const v = (y / H) * NC, ci = Math.floor(v), f = v - ci;     // f: 0 at course top edge (towards ridge) .. 1 at lower edge
    const band = Math.floor((x / W) * 2);
    const tn = tint[(ci % NC) * 2 + band];
    const n1 = N(x * 0.5, y * 0.5, 2), n2 = N(x * 2.1, y * 2.1, 3);
    // height: tile surface rises towards its lower (exposed) end, step down at the edge
    let hh = 0.35 + 0.65 * Math.pow(f, 1.4);
    const edge = Math.max(0, (f - 0.9) / 0.1);                     // rounded lip
    hh -= edge * edge * 0.6;
    hh += (n2 - 0.5) * 0.05;
    hgt[y * W + x] = hh;
    // colour
    let g = 0.085 * tn * (0.9 + 0.2 * n1) * (0.94 + 0.12 * n2);
    const shadow = Math.max(0, 1 - f / 0.18);                       // shadow under the lip of the tile above
    g *= 1 - 0.35 * shadow * shadow;
    g *= 1 + 0.06 * Math.max(0, (f - 0.75) / 0.25) * (1 - edge);   // worn lighter lip
    let R = g * 0.97, G = g * 1.0, B = g * 1.04;
    // lichen / moss
    for (const L of lich) {
      let dx = Math.abs(x - L[0]); dx = Math.min(dx, W - dx); let dy = Math.abs(y - L[1]); dy = Math.min(dy, H - dy);
      const d = Math.hypot(dx, dy) / L[2];
      if (d < 1.4) {
        const m = Math.max(0, 1 - d) * (0.6 + 0.6 * N(x * 3, y * 3, 3));
        if (L[3] < 0.55) { R = R * (1 - m) + 0.2 * m; G = G * (1 - m) + 0.205 * m; B = B * (1 - m) + 0.17 * m; }       // pale crustose lichen
        else if (L[3] < 0.8) { R = R * (1 - m) + 0.035 * m; G = G * (1 - m) + 0.05 * m; B = B * (1 - m) + 0.02 * m; }   // dark moss
        else { R = R * (1 - m) + 0.17 * m; G = G * (1 - m) + 0.15 * m; B = B * (1 - m) + 0.08 * m; }                  // ochre lichen
      }
    }
    const i = (y * W + x) * 4;
    col[i] = Math.pow(R, 1 / 2.2) * 255; col[i + 1] = Math.pow(G, 1 / 2.2) * 255; col[i + 2] = Math.pow(B, 1 / 2.2) * 255; col[i + 3] = 255;
    rough[y * W + x] = 0.72 + 0.16 * n1 - 0.1 * shadow;
  }
  const c = canvas(W, H); const g2 = c.getContext('2d', { willReadFrequently: true }); const img = g2.createImageData(W, H); img.data.set(col); g2.putImageData(img, 0, 0);
  const rep = [1 / U, 1 / V];
  return {
    map: tex(c, true, ctx.renderer, rep),
    normalMap: tex(normalCanvas(hgt, W, H, 3.0), false, ctx.renderer, rep),
    roughnessMap: tex(grayCanvas(rough, W, H), false, ctx.renderer, rep),
  };
}

// ------------------------------------------------------------------------------ dressed brick
/** 砖细 dressed (ground) brick facing: 1.2 m (u) x 0.6 m (v). Joints across u every ~0.3-0.42 m. */
export function makeDressedBrickTextures(ctx, seed = 7) {
  const W = 1024, H = 512, U = 1.2, V = 0.6;
  const N = noiseSampler(ctx.noiseTexture), r = rng(seed);
  // joints: two rows (v halves) with staggered piece lengths so a band of any width reads naturally
  const rows = [[], []];
  for (let k = 0; k < 2; k++) { let u = r() * 0.2; while (u < U) { rows[k].push(u); u += 0.28 + r() * 0.14; } }
  // r5 (arch#9): per-brick value spread +-6 % (was +-10 %)
  const tints = rows.map((row) => row.map(() => 0.94 + 0.12 * r()));
  const col = new Uint8ClampedArray(W * H * 4), hgt = new Float32Array(W * H), rough = new Float32Array(W * H);
  const pxU = W / U;
  for (let y = 0; y < H; y++) {
    const row = y < H / 2 ? 0 : 1; const joints = rows[row];
    for (let x = 0; x < W; x++) {
      const u = x / pxU;
      let jd = 1e9, pi = 0;
      for (let j = 0; j < joints.length; j++) { let d = Math.abs(u - joints[j]); d = Math.min(d, U - d); if (d < jd) jd = d; if (joints[j] <= u) pi = j; }
      const jpx = jd * pxU;
      const n1 = N(x * 0.35, y * 0.35, 1), n2 = N(x * 1.3, y * 1.3, 3), n3 = N(x * 0.08, y * 0.08, 0);
      const joint = Math.max(0, 1 - jpx / 1.0);    // r5 (arch#9): near-invisible putty joints (narrower, closer in value)
      const chip = (n2 > 0.7 && jpx < 6) ? (n2 - 0.7) * 3.3 : 0;
      const arris = Math.max(0, 1 - Math.abs(jpx - 2.0) / 1.4);   // r3: worn dark arris either side of the joint
      // r5 (arch#9): rubbed 水磨青砖 is a mid, slightly warm grey (~0.23 linear, lighter than the roof tiles, close to
      // the 勒脚 brick), not near-black slate blue (was 0.205 x cool tint, and the wet / grime terms took it to ~0.1)
      let g = 0.235 * tints[row][pi] * (0.93 + 0.14 * n1) * (0.96 + 0.08 * n2) * (0.92 + 0.16 * n3);
      g *= 1 - 0.18 * arris;
      g = g * (1 - joint) + 0.29 * joint;          // thin lime putty joint (r3: lighter, reads at 1-2 m; r5: 0.38 -> 0.29)
      g *= 1 - 0.22 * chip;
      const i = (y * W + x) * 4;
      col[i] = Math.pow(g * 1.015, 1 / 2.2) * 255; col[i + 1] = Math.pow(g * 1.0, 1 / 2.2) * 255; col[i + 2] = Math.pow(g * 0.975, 1 / 2.2) * 255; col[i + 3] = 255;
      hgt[y * W + x] = -joint * 0.45 - arris * 0.12 - chip * 0.5 + (n2 - 0.5) * 0.04 + (n1 - 0.5) * 0.05;
      rough[y * W + x] = 0.58 + 0.2 * n1 + 0.15 * joint;
    }
  }
  const c = canvas(W, H); const g2 = c.getContext('2d', { willReadFrequently: true }); const img = g2.createImageData(W, H); img.data.set(col); g2.putImageData(img, 0, 0);
  const rep = [1 / U, 1 / V];
  return {
    canvas: c, hgt, rgba: col, W, H,
    map: tex(c, true, ctx.renderer, rep),
    normalMap: tex(normalCanvas(hgt, W, H, 2.2), false, ctx.renderer, rep),
    roughnessMap: ormTex(rough, hgt, W, H, ctx.renderer, rep),      // r3b: height in .a for POM
  };
}

// ------------------------------------------------------------------------ 飞砖 corbel courses (r5)
/** r5 (detail#15): the 砖细 corbel under the coping = three corbelled brick courses (抛方 band, rounded 混 course,
 *  抛方 band), each 4-4.6 cm, stepping out 3-3.5 cm, with 6 mm recessed lime bed joints. Profile (u lateral from the
 *  wall centre line, v relative to the coping top H; listed CCW so the outside is on the right of travel) and the
 *  course / joint band of every profile edge (for the texture: staggered head joints per course). */
export const CORBEL = (() => {
  const P = [[0.188, -0.47], [0.216, -0.47], [0.22, -0.466], [0.22, -0.424], [0.216, -0.424], [0.216, -0.418], [0.235, -0.418],
    [0.245, -0.4155, 1], [0.2515, -0.409, 1], [0.255, -0.399, 1], [0.255, -0.376], [0.251, -0.376], [0.251, -0.37], [0.286, -0.37],
    [0.29, -0.366], [0.29, -0.33], [0.12, -0.33]];
  const band = [0, 0, 0, -1, -1, 1, 1, 1, 1, 1, -1, -1, 2, 2, 2, 2];      // per edge: course index, -1 = lime joint
  const len = [0]; for (let j = 1; j < P.length; j++) len.push(len[j - 1] + Math.hypot(P[j][0] - P[j - 1][0], P[j][1] - P[j - 1][1]));
  const bands = band.map((k, j) => ({ k, v0: len[j], v1: len[j + 1] }));
  return { P, bands, total: len[len.length - 1], bodyTop: -0.47, top: -0.33, front: 0.29 };
})();

/** texture for the corbel sweep: u = run arc length (1.2 m tile), v = profile length (CORBEL.total). Bricks 0.24 m,
 *  head joints staggered by half a brick per course, lime bed / head joints, rubbed faces with small chips. */
export function makeCorbelTextures(ctx) {
  const U = 1.2, V = 0.25, W = 1024, H = 256, pxU = W / U;
  const N = noiseSampler(ctx.noiseTexture), r = rng(23);
  const col = new Uint8ClampedArray(W * H * 4), hgt = new Float32Array(W * H), rough = new Float32Array(W * H);
  const NB = 5, Lb = U / NB;
  const heads = [0, 1, 2].map((k) => { const o = (k % 2 ? 0.5 : 0) * Lb + 0.03 * k; const a = []; for (let i = 0; i < NB; i++) a.push((o + i * Lb + (r() - 0.5) * 0.012 + U) % U); return a; });
  const tints = [0, 1, 2].map(() => Array.from({ length: NB }, () => 0.94 + 0.12 * r()));
  for (let y = 0; y < H; y++) {
    const v = (1 - (y + 0.5) / H) * V;                      // canvas row 0 = v top (flipY)
    let k = -2, dB = 1;
    for (const b of CORBEL.bands) if (v >= b.v0 && v < b.v1) { k = b.k; dB = Math.min(v - b.v0, b.v1 - v); }
    for (let x = 0; x < W; x++) {
      const u = x / pxU, i = (y * W + x) * 4;
      const n1 = N(x * 0.35, y * 0.35, 1), n2 = N(x * 1.3, y * 1.3, 3);
      let g, hh, rr;
      if (k >= 0) {
        let jd = 1e9, pi = 0;
        const hs = heads[k];
        for (let j = 0; j < hs.length; j++) { let d = Math.abs(u - hs[j]); d = Math.min(d, U - d); if (d < jd) jd = d; if (hs[j] <= u) pi = j; }
        const jpx = jd * pxU;
        const joint = Math.max(0, 1 - jpx / 1.6);
        const chip = (n2 > 0.72 && (jpx < 7 || dB * pxU < 3)) ? (n2 - 0.72) * 3.5 : 0;
        g = 0.235 * tints[k][pi] * (0.93 + 0.14 * n1) * (0.96 + 0.08 * n2);
        g = g * (1 - joint) + 0.31 * joint;
        g *= 1 - 0.22 * chip;
        hh = -joint * 0.45 - chip * 0.5 + (n2 - 0.5) * 0.04 + (n1 - 0.5) * 0.05;
        rr = 0.58 + 0.2 * n1 + 0.15 * joint;
      } else {
        // recessed lime bed joint (or the hidden top)
        g = (k === -1 ? 0.27 : 0.2) * (0.9 + 0.2 * n1);
        hh = -0.45; rr = 0.85;
      }
      col[i] = Math.pow(g * 1.015, 1 / 2.2) * 255; col[i + 1] = Math.pow(g, 1 / 2.2) * 255; col[i + 2] = Math.pow(g * 0.975, 1 / 2.2) * 255; col[i + 3] = 255;
      hgt[y * W + x] = hh; rough[y * W + x] = rr;
    }
  }
  const c = canvas(W, H); const g2 = c.getContext('2d', { willReadFrequently: true }); const img = g2.createImageData(W, H); img.data.set(col); g2.putImageData(img, 0, 0);
  const rep = [1 / U, 1 / V];
  return {
    map: tex(c, true, ctx.renderer, rep),
    normalMap: tex(normalCanvas(hgt, W, H, 2.2), false, ctx.renderer, rep),
    roughnessMap: ormTex(rough, hgt, W, H, ctx.renderer, rep),
  };
}

// --------------------------------------------------------------------------- calligraphy
/** Draw characters (array) right-to-left horizontally into a mask canvas. Returns canvas (white glyphs, alpha). */
function glyphMask(W, H, chars, font, sizeFrac, opts = {}) {
  const c = canvas(W, H), g = c.getContext('2d', { willReadFrequently: true });
  g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle';
  const n = chars.length, fs = Math.floor(H * sizeFrac);
  g.font = `${opts.weight || ''} ${fs}px ${font}`;
  const x0 = opts.x0 ?? 0.12, x1 = opts.x1 ?? 0.88;
  for (let i = 0; i < n; i++) {
    const t = n === 1 ? 0.5 : i / (n - 1);
    const x = W * (x1 - (x1 - x0) * t);          // first char at right
    g.save(); g.translate(x, H * (opts.y ?? 0.52)); g.scale(opts.sx ?? 1, opts.sy ?? 1); g.fillText(chars[i], 0, 0); g.restore();
  }
  return c;
}
function finish(ctx, W, H, col, hgt, rough, k, raw) {
  if (raw) return { W, H, col, hgt, rough, k };
  const c = canvas(W, H); const g2 = c.getContext('2d', { willReadFrequently: true }); const img = g2.createImageData(W, H); img.data.set(col); g2.putImageData(img, 0, 0);
  return { map: tex(c, true, ctx.renderer), normalMap: tex(normalCanvas(hgt, W, H, k, false), false, ctx.renderer), roughnessMap: tex(grayCanvas(rough, W, H), false, ctx.renderer) };
}
/** vertical small inscription (款) column: chars top->bottom at (x, y0) */
function drawColumn(g, chars, x, y0, size, font) {
  g.font = `${size}px ${font}`; g.textAlign = 'center'; g.textBaseline = 'middle';
  for (let i = 0; i < chars.length; i++) g.fillText(chars[i], x, y0 + i * size * 1.05);
}

/** 砖额 brick plaque: dressed brick field with incised ink-filled characters. aspect W:H */
export function makeBrickPlaque(ctx, chars, opts = {}) {
  const W = opts.w || 1024, H = opts.h || 320;
  const base = opts.base || makeDressedBrickTextures(ctx, opts.seed || 33);
  const N = noiseSampler(ctx.noiseTexture);
  const m = glyphMask(W, H, chars, opts.font || FONT_LI, opts.size || 0.66, { x0: opts.x0 ?? 0.15, x1: opts.x1 ?? 0.85, y: 0.53 });
  // small 款 columns
  const g = m.getContext('2d', { willReadFrequently: true }); g.fillStyle = '#fff';
  if (opts.left) drawColumn(g, opts.left, W * 0.055, H * 0.25, H * 0.085, FONT_KAI);
  if (opts.right) drawColumn(g, opts.right, W * 0.945, H * 0.2, H * 0.085, FONT_KAI);
  let mask = readMask(m);
  const soft = blur(mask, W, H, 2, false);
  // base colour from the brick canvas (stretched sample, single piece look)
  const bc = base.rgba, BW = base.W, BH = base.H;
  const col = new Uint8ClampedArray(W * H * 4), hgt = new Float32Array(W * H), rough = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const sx = Math.floor((x / W) * 300 + 400) % BW, sy = Math.floor((y / H) * 200 + 20) % BH;
    const bi = (sy * BW + sx) * 4, i = (y * W + x) * 4;
    const k = soft[y * W + x];
    const n = N(x * 0.7, y * 0.7, 2);
    const ink = 0.22 + 0.1 * n;
    const edgeShade = Math.max(0, Math.min(1, (soft[Math.min(H - 1, y + 2) * W + x] - k) * 4)); // lower lip shadow
    for (let ch = 0; ch < 3; ch++) {
      const b = bc[bi + ch] / 255;
      let v = b * (1 - k * (1 - ink)) * (1 - 0.25 * edgeShade);
      col[i + ch] = Math.max(0, Math.min(255, v * 255));
    }
    col[i + 3] = 255;
    hgt[y * W + x] = -k * 1.0 + (n - 0.5) * 0.04;
    rough[y * W + x] = 0.62 + 0.15 * n + 0.1 * k;
  }
  return finish(ctx, W, H, col, hgt, rough, 3.5, opts.raw);
}

/** Wooden 匾额: dark lacquered board, raised border, green 石绿 characters, small 款 + red seal. */
export function makeWoodPlaque(ctx, chars, opts = {}) {
  const W = opts.w || 768, H = opts.h || 320;
  const N = noiseSampler(ctx.noiseTexture);
  const m = glyphMask(W, H, chars, opts.font || FONT_XING, opts.size || 0.7, { x0: 0.3, x1: 0.72, y: 0.53 });
  const g = m.getContext('2d', { willReadFrequently: true }); g.fillStyle = '#fff';
  drawColumn(g, opts.left || ['壬', '寅', '秋'], W * 0.12, H * 0.32, H * 0.075, FONT_KAI);
  drawColumn(g, opts.right || ['補', '園', '主', '人'], W * 0.89, H * 0.22, H * 0.07, FONT_KAI);
  const mask = blur(readMask(m), W, H, 1, false);
  const sealX = W * 0.12, sealY = H * 0.66, sealS = H * 0.085;
  const col = new Uint8ClampedArray(W * H * 4), hgt = new Float32Array(W * H), rough = new Float32Array(W * H);
  const B = 0.06 * H; // border width
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4, k = mask[y * W + x];
    const grain = N(x * 0.05, y * 1.6, 1) * 0.6 + N(x * 0.2, y * 3.0, 2) * 0.4;
    const dEdge = Math.min(x, y, W - 1 - x, H - 1 - y);
    const border = dEdge < B ? 1 : 0, bevel = Math.max(0, 1 - Math.abs(dEdge - B) / 3);
    let R = 0.055 + 0.03 * grain, G = 0.038 + 0.02 * grain, Bc = 0.03 + 0.015 * grain;   // dark chestnut lacquer
    if (border) { R *= 1.35; G *= 1.3; Bc *= 1.25; }
    // worn lacquer patches
    const wear = Math.max(0, N(x * 0.6, y * 0.6, 3) - 0.72) * 2.5;
    R += wear * 0.08; G += wear * 0.05; Bc += wear * 0.03;
    // green characters
    R = R * (1 - k) + 0.20 * k; G = G * (1 - k) + 0.36 * k; Bc = Bc * (1 - k) + 0.27 * k;
    // seal
    const inSeal = Math.abs(x - sealX) < sealS && Math.abs(y - sealY) < sealS;
    if (inSeal) { const sn = N(x * 2, y * 2, 3); const ring = Math.abs(x - sealX) > sealS * 0.82 || Math.abs(y - sealY) > sealS * 0.82; const glyph = (Math.sin(x * 0.9) * Math.sin(y * 0.7) > 0.2) || ring; if (glyph && sn > 0.3) { R = 0.45; G = 0.07; Bc = 0.05; } }
    col[i] = Math.pow(Math.min(1, R), 1 / 2.2) * 255; col[i + 1] = Math.pow(Math.min(1, G), 1 / 2.2) * 255; col[i + 2] = Math.pow(Math.min(1, Bc), 1 / 2.2) * 255; col[i + 3] = 255;
    hgt[y * W + x] = (border ? 0.5 : 0) + k * 0.6 + grain * 0.04 - bevel * 0.1;
    rough[y * W + x] = border ? 0.45 : 0.38 + 0.2 * wear + 0.15 * k;
  }
  return finish(ctx, W, H, col, hgt, rough, 2.5, opts.raw);
}

/** Door-hood carved panels atlas: left half = 字碑 with chars (incised), right half = 兜肚 floral relief. */
export function makeHoodPanels(ctx, chars, opts = {}) {
  const W = 1024, H = 256;
  const N = noiseSampler(ctx.noiseTexture), r = rng(5);
  const base = opts.base || makeDressedBrickTextures(ctx, 21);
  const bc = base.rgba, BW = base.W, BH = base.H;
  // relief height canvas
  const hc = canvas(W, H), g = hc.getContext('2d', { willReadFrequently: true });
  g.fillStyle = '#000'; g.fillRect(0, 0, W, H);
  // 字碑 (left 512): raised frame + incised chars
  g.strokeStyle = '#fff'; g.lineWidth = 10; g.strokeRect(14, 14, 512 - 28, H - 28);
  g.lineWidth = 3; g.strokeRect(32, 32, 512 - 64, H - 64);
  // 兜肚 (right 512): cartouche with 如意 cloud-head corners, central medallion with an eight-petal flower,
  // symmetric 卷草 scrolls with leaves — the usual Suzhou 砖雕 vocabulary
  g.save(); g.translate(512, 0);
  g.fillStyle = '#fff'; g.strokeStyle = '#fff'; g.lineCap = 'round'; g.lineJoin = 'round';
  g.lineWidth = 9; g.strokeRect(14, 14, 512 - 28, H - 28);
  g.lineWidth = 3; g.strokeRect(30, 30, 512 - 60, H - 60);
  const ruyi = (x, y, sx, sy) => { g.save(); g.translate(x, y); g.scale(sx, sy); g.lineWidth = 6; g.beginPath();
    g.moveTo(0, 46); g.bezierCurveTo(0, 18, 10, 8, 24, 10); g.bezierCurveTo(18, 0, 36, -4, 40, 10); g.bezierCurveTo(54, 8, 58, 26, 46, 30);
    g.bezierCurveTo(40, 34, 30, 30, 32, 22); g.stroke(); g.beginPath(); g.moveTo(46, 30); g.lineTo(46, 0); g.moveTo(0, 46); g.lineTo(30, 46); g.stroke(); g.restore(); };
  ruyi(36, 36, 1, 1); ruyi(476, 36, -1, 1); ruyi(36, H - 36, 1, -1); ruyi(476, H - 36, -1, -1);
  const cx = 256, cy = H / 2;
  g.lineWidth = 6; g.beginPath(); g.arc(cx, cy, 52, 0, Math.PI * 2); g.stroke();
  for (let p = 0; p < 8; p++) { const a = p * Math.PI / 4; g.beginPath(); g.ellipse(cx + Math.cos(a) * 25, cy + Math.sin(a) * 25, 17, 8, a, 0, Math.PI * 2); g.fill(); }
  g.beginPath(); g.arc(cx, cy, 9, 0, Math.PI * 2); g.fill();
  for (const sd of [-1, 1]) {
    g.save(); g.translate(cx, cy); g.scale(sd, 1);
    g.lineWidth = 8; g.beginPath(); g.moveTo(52, 0);
    g.bezierCurveTo(80, -40, 120, -42, 140, -10); g.bezierCurveTo(156, 18, 190, 22, 200, -6); g.stroke();
    g.lineWidth = 5; g.beginPath(); g.moveTo(140, -10); g.bezierCurveTo(130, 20, 104, 30, 92, 14); g.bezierCurveTo(86, 4, 96, -2, 102, 6); g.stroke();
    g.beginPath(); g.moveTo(200, -6); g.bezierCurveTo(206, -30, 186, -42, 176, -30); g.stroke();
    for (const [lx, ly, ang] of [[96, -34, -0.5], [126, 26, 0.7], [168, 10, -0.9], [186, -40, 0.4], [70, 24, 0.9]]) { g.beginPath(); g.ellipse(lx, ly, 15, 6, ang, 0, Math.PI * 2); g.fill(); }
    g.restore();
  }
  g.restore();
  let hgtRelief = blur(readMask(hc, 0), W, H, 2, false);
  // characters (incised) in 字碑
  const m = canvas(W, H), mg = m.getContext('2d', { willReadFrequently: true }); mg.fillStyle = '#fff'; mg.textAlign = 'center'; mg.textBaseline = 'middle';
  mg.font = `${Math.floor(H * 0.58)}px ${FONT_LI}`;
  const n = chars.length;
  for (let i = 0; i < n; i++) mg.fillText(chars[i], 512 * (0.72 - 0.44 * (n === 1 ? 0.5 : i / (n - 1))), H * 0.53);
  const glyph = blur(readMask(m), W, H, 1, false);
  const col = new Uint8ClampedArray(W * H * 4), hgt = new Float32Array(W * H), rough = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const sx = (x * 1 + 37) % BW, sy = (y + 100) % BH, bi = (sy * BW + sx) * 4, i = (y * W + x) * 4;
    const rel = hgtRelief[y * W + x], gk = glyph[y * W + x], nn = N(x, y, 3);
    const recess = x >= 512 ? (1 - rel) * 0.35 : 0;          // carved background is recessed & dirtier
    for (let ch = 0; ch < 3; ch++) col[i + ch] = Math.max(0, Math.min(255, bc[bi + ch] * (1 - recess * 0.9) * (1 - gk * 0.7) * (0.95 + 0.1 * nn)));
    col[i + 3] = 255;
    hgt[y * W + x] = rel * 0.9 - gk * 0.9;
    rough[y * W + x] = 0.6 + 0.2 * recess + 0.1 * nn;
  }
  return finish(ctx, W, H, col, hgt, rough, 4.0, opts.raw);
}

/** 望砖 thin roof-board bricks seen from below (between rafters): 0.84 x 0.88 m, 4 x 8 bricks. */
export function makeWangzhuan(ctx) {
  const W = 256, H = 256, U = 0.84, V = 0.88;
  const N = noiseSampler(ctx.noiseTexture), r = rng(17);
  const t = []; for (let i = 0; i < 64; i++) t.push(0.85 + 0.3 * r());
  const col = new Uint8ClampedArray(W * H * 4), hgt = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const bu = (x / W) * 4, bv = (y / H) * 8, iu = Math.floor(bu), iv = Math.floor(bv);
    const fu = bu - iu, fv = bv - iv;
    const j = Math.min(fu, 1 - fu, (fv) * 0.5, (1 - fv) * 0.5);
    const joint = j < 0.012 ? 1 : 0;
    const n = N(x * 1.5, y * 1.5, 2);
    let gv = 0.34 * t[(iv * 4 + iu) % 64] * (0.9 + 0.2 * n);
    gv *= 1 - 0.3 * Math.pow(N(x * 0.3, y * 0.3, 0), 2); // smoke staining
    if (joint) gv = 0.42;
    const i = (y * W + x) * 4;
    col[i] = Math.pow(gv * 0.98, 1 / 2.2) * 255; col[i + 1] = Math.pow(gv, 1 / 2.2) * 255; col[i + 2] = Math.pow(gv * 1.02, 1 / 2.2) * 255; col[i + 3] = 255;
    hgt[y * W + x] = -joint * 0.4 + n * 0.05;
  }
  const c = canvas(W, H); const g2 = c.getContext('2d', { willReadFrequently: true }); const img = g2.createImageData(W, H); img.data.set(col); g2.putImageData(img, 0, 0);
  const rgh = new Float32Array(W * H); for (let i = 0; i < W * H; i++) rgh[i] = 0.82 + 0.1 * (hgt[i] + 0.4);
  return { map: tex(c, true, ctx.renderer, [1 / U, 1 / V]), normalMap: tex(normalCanvas(hgt, W, H, 1.5), false, ctx.renderer, [1 / U, 1 / V]), roughnessMap: tex(grayCanvas(rgh, W, H), false, ctx.renderer, [1 / U, 1 / V]) };
}

/** 书条石 inscribed stone tablet (vertical text columns, right to left). */
export function makeStoneTablet(ctx, text, cols = 9, opts = {}) {
  const W = 1024, H = 384;
  const N = noiseSampler(ctx.noiseTexture);
  const m = canvas(W, H), g = m.getContext('2d', { willReadFrequently: true }); g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle';
  const per = Math.ceil(text.length / cols), fs = Math.floor((H * 0.82) / per);
  g.font = `${fs}px ${FONT_XING}`;
  let k = 0;
  for (let c = 0; c < cols; c++) {
    const x = W * (0.92 - c * (0.8 / (cols - 1)));
    for (let i = 0; i < per && k < text.length; i++, k++) g.fillText(text[k], x + Math.sin(k) * 2, H * 0.1 + fs * (i + 0.5));
  }
  const mask = blur(readMask(m), W, H, 1, false);
  const col = new Uint8ClampedArray(W * H * 4), hgt = new Float32Array(W * H), rough = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4, kk = mask[y * W + x];
    const n = N(x * 0.6, y * 0.6, 2), n2 = N(x * 2.5, y * 2.5, 3);
    let v = 0.06 + 0.022 * n + 0.012 * n2;               // dark 青石, polished
    v = v * (1 - kk) + (0.19 + 0.05 * n2) * kk;            // incised strokes read pale (rough cut, lime dust)
    const lime = Math.max(0, N(x * 0.15, y * 0.15, 0) - 0.62) * 0.4;   // faint white bloom
    v += lime * 0.12;
    col[i] = Math.pow(v * 0.96, 1 / 2.2) * 255; col[i + 1] = Math.pow(v, 1 / 2.2) * 255; col[i + 2] = Math.pow(v * 1.05, 1 / 2.2) * 255; col[i + 3] = 255;
    hgt[y * W + x] = -kk * 0.8 + n2 * 0.06;
    rough[y * W + x] = 0.35 + 0.25 * n + 0.2 * kk;
  }
  return finish(ctx, W, H, col, hgt, rough, 3.0, opts.raw);
}

/**
 * All inscribed panels in ONE atlas (one material / draw call): returns textures + uv rects.
 * rect: [u0, v0, u1, v1] in texture space (v up).
 */
export function makeSignsAtlas(ctx, brickBase) {
  const AW = 2048, AH = 1024;
  const parts = {
    moon: makeBrickPlaque(ctx, ['別', '有', '洞', '天'], { left: ['補', '園', '題'], right: ['乙', '卯', '夏'], size: 0.62, base: brickBase, raw: true }),
    moon2: makeBrickPlaque(ctx, ['通', '幽'], { size: 0.66, w: 640, h: 300, base: brickBase, raw: true, x0: 0.28, x1: 0.72 }),
    hood: makeHoodPanels(ctx, ['涉', '趣'], { base: brickBase, raw: true }),
    pine: makeWoodPlaque(ctx, ['聽', '松'], { raw: true, font: FONT_LI, size: 0.62 }),
    tablet: makeStoneTablet(ctx, '莫聽穿林打葉聲何妨吟嘯且徐行竹杖芒鞋輕勝馬誰怕一蓑煙雨任平生料峭春風吹酒醒微冷山頭斜照卻相迎回首向來蕭瑟處歸去也無風雨也無晴', 9, { raw: true }),
  };
  const place = { moon: [0, 0], moon2: [1040, 0], hood: [0, 352], pine: [1040, 352], tablet: [0, 624] };
  const col = new Uint8ClampedArray(AW * AH * 4), nrmA = new Uint8ClampedArray(AW * AH * 4), rough = new Float32Array(AW * AH).fill(0.7);
  for (let i = 0; i < AW * AH; i++) { col[i * 4 + 3] = 255; nrmA[i * 4] = 128; nrmA[i * 4 + 1] = 128; nrmA[i * 4 + 2] = 255; nrmA[i * 4 + 3] = 255; }
  const rects = {};
  for (const [k, p] of Object.entries(parts)) {
    const [ox, oy] = place[k];
    const nc = normalCanvas(p.hgt, p.W, p.H, p.k, false).getContext('2d', { willReadFrequently: true }).getImageData(0, 0, p.W, p.H).data;
    for (let y = 0; y < p.H; y++) for (let x = 0; x < p.W; x++) {
      const si = (y * p.W + x) * 4, di = ((oy + y) * AW + ox + x) * 4;
      col[di] = p.col[si]; col[di + 1] = p.col[si + 1]; col[di + 2] = p.col[si + 2];
      nrmA[di] = nc[si]; nrmA[di + 1] = nc[si + 1]; nrmA[di + 2] = nc[si + 2];
      rough[(oy + y) * AW + ox + x] = p.rough[y * p.W + x];
    }
    rects[k] = [(ox + 0.5) / AW, 1 - (oy + p.H - 0.5) / AH, (ox + p.W - 0.5) / AW, 1 - (oy + 0.5) / AH];
  }
  const mk = (data) => { const c = canvas(AW, AH); const g = c.getContext('2d', { willReadFrequently: true }); const img = g.createImageData(AW, AH); img.data.set(data); g.putImageData(img, 0, 0); return c; };
  const t = (c, srgb) => { const x = tex(c, srgb, ctx.renderer); x.wrapS = x.wrapT = THREE.ClampToEdgeWrapping; return x; };
  return { map: t(mk(col), true), normalMap: t(mk(nrmA), false), roughnessMap: t(grayCanvas(rough, AW, AH), false), rects };
}

/** vertical grime streak alpha (for decals under sills / coping drips): soft, organic, uneven. */
export function makeStreakAlpha(ctx) {
  const W = 256, H = 256, r = rng(3);
  const N = noiseSampler(ctx.noiseTexture);
  const a = new Float32Array(W * H);
  const streaks = []; for (let i = 0; i < 9; i++) streaks.push([W * (0.12 + 0.76 * r()), 8 + r() * 26, 0.25 + 0.6 * r(), 0.35 + 0.65 * r()]);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const fy = y / H; let v = 0;
    const wob = (N(x * 0.05, y * 0.6, 1) - 0.5) * 18;
    for (const s of streaks) { const d = Math.abs(x + wob - s[0]) / s[1]; if (d < 1) v = Math.max(v, (1 - d * d) * s[2] * Math.pow(Math.max(0, 1 - fy / s[3]), 1.5)); }
    const top = Math.max(0, 1 - fy / 0.14) * 0.55;          // general damp band right under the sill
    const edge = Math.min(1, Math.min(x, W - 1 - x) / (W * 0.18));
    a[y * W + x] = Math.min(1, (Math.max(v, top) * (0.55 + 0.6 * N(x * 0.4, y * 0.9, 2))) * edge);
  }
  const c = canvas(W, H), g = c.getContext('2d', { willReadFrequently: true }), img = g.createImageData(W, H);
  for (let i = 0; i < W * H; i++) { img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = a[i] * 255; img.data[i * 4 + 3] = 255; }
  g.putImageData(img, 0, 0);
  const t = tex(c, false, ctx.renderer); t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping; return t;
}

// ------------------------------------------------------------------------- far roof (corrugated look)
/** 蝴蝶瓦 roof seen from afar on a FLAT slope: U across (0.48 m = 2 lanes, cover crests at u = 0 / 0.24),
 *  V down-slope (0.6 m = 8 courses). Height in metres -> normal map; pans darker, crests catch the sky. */
export function makeFarRoofTextures(ctx) {
  const W = 256, H = 320, U = 0.48, V = 0.6, NC = 8;
  const N = noiseSampler(ctx.noiseTexture), r = rng(57);
  const col = new Uint8ClampedArray(W * H * 4), hgt = new Float32Array(W * H), rough = new Float32Array(W * H);
  const tint = []; for (let i = 0; i < NC * 4; i++) tint.push(0.82 + 0.3 * r());
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const u = (x / W) * U, v = (y / H) * V;
    const lane = Math.floor(u / 0.24), lu = u - lane * 0.24;
    const dc = Math.min(lu, 0.24 - lu);
    const ci = Math.floor((v / V) * NC), f = (v / V) * NC - ci;
    const n1 = N(x * 0.6, y * 0.6, 2), n2 = N(x * 2.3, y * 2.3, 3);
    let hh; const isCover = dc < 0.085;
    if (isCover) { const q = dc / 0.085; hh = 0.012 + 0.03 * Math.sqrt(Math.max(0, 1 - q * q)); }
    else { const q = (dc - 0.085) / (0.12 - 0.085); hh = -0.018 * Math.sin(Math.min(1, q) * Math.PI / 2); }
    hh += 0.006 * Math.pow(f, 1.3) - (f > 0.92 ? (f - 0.92) / 0.08 * 0.008 : 0);
    hh += (n2 - 0.5) * 0.002;
    hgt[y * W + x] = hh;
    const tn = tint[(ci * 4 + lane * 2 + (isCover ? 1 : 0)) % tint.length];
    let g = (isCover ? 0.084 : 0.034) * tn * (0.9 + 0.2 * n1);
    g *= 1 - 0.5 * Math.max(0, 1 - f / 0.22) ** 2;
    const moss = !isCover ? Math.max(0, N(x * 0.25 + 3, y * 0.12, 1) - 0.55) * 1.6 : 0;
    let R = g * 0.97, G = g, B = g * 1.04;
    R = R * (1 - moss) + 0.04 * moss; G = G * (1 - moss) + 0.055 * moss; B = B * (1 - moss) + 0.025 * moss;
    if (isCover && n2 > 0.8) { const l = (n2 - 0.8) * 3; R = R * (1 - l) + 0.19 * l; G = G * (1 - l) + 0.2 * l; B = B * (1 - l) + 0.16 * l; }
    const i = (y * W + x) * 4;
    col[i] = Math.pow(R, 1 / 2.2) * 255; col[i + 1] = Math.pow(G, 1 / 2.2) * 255; col[i + 2] = Math.pow(B, 1 / 2.2) * 255; col[i + 3] = 255;
    rough[y * W + x] = 0.7 + 0.15 * n1 + (isCover ? -0.05 : 0.08);
  }
  const c = canvas(W, H); const g2 = c.getContext('2d', { willReadFrequently: true }); const img = g2.createImageData(W, H); img.data.set(col); g2.putImageData(img, 0, 0);
  const rep = [1 / U, 1 / V];
  const texel = U / W;
  return { map: tex(c, true, ctx.renderer, rep), normalMap: tex(normalCanvas(hgt, W, H, 0.5 / texel), false, ctx.renderer, rep), roughnessMap: tex(grayCanvas(rough, W, H), false, ctx.renderer, rep) };
}

// ------------------------------------------------------------------------- 方砖 floor tiles
/** 0.8 x 0.8 m (2 x 2 tiles of 0.4 m), dark grey clay, worn, 3 mm lime joints. */
export function makeSquareTiles(ctx) {
  const W = 512, H = 512, S = 0.8;
  const N = noiseSampler(ctx.noiseTexture), r = rng(23);
  const tt = []; for (let i = 0; i < 4; i++) tt.push(0.88 + 0.22 * r());
  const col = new Uint8ClampedArray(W * H * 4), hgt = new Float32Array(W * H), rough = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const u = x / W * 2, v = y / H * 2, iu = Math.floor(u), iv = Math.floor(v), fu = u - iu, fv = v - iv;
    const jd = Math.min(fu, 1 - fu, fv, 1 - fv) * 0.4;
    const joint = Math.max(0, 1 - jd / 0.0025);
    const n1 = N(x * 0.5, y * 0.5, 2), n2 = N(x * 1.8, y * 1.8, 3), n3 = N(x * 0.1, y * 0.1, 0);
    let g = 0.13 * tt[iv * 2 + iu] * (0.88 + 0.24 * n1) * (0.92 + 0.16 * n3);
    g *= 1 - 0.18 * Math.max(0, 1 - jd / 0.03);
    g = g * (1 - joint) + 0.2 * joint;
    const i = (y * W + x) * 4;
    col[i] = Math.pow(g * 0.98, 1 / 2.2) * 255; col[i + 1] = Math.pow(g, 1 / 2.2) * 255; col[i + 2] = Math.pow(g * 1.02, 1 / 2.2) * 255; col[i + 3] = 255;
    hgt[y * W + x] = -joint * 0.5 - Math.max(0, 1 - jd / 0.012) * 0.12 + (n2 - 0.5) * 0.04;
    rough[y * W + x] = 0.55 + 0.25 * n1 + 0.15 * joint;
  }
  const c = canvas(W, H); const g2 = c.getContext('2d', { willReadFrequently: true }); const img = g2.createImageData(W, H); img.data.set(col); g2.putImageData(img, 0, 0);
  const rep = [1 / S, 1 / S];
  return { map: tex(c, true, ctx.renderer, rep), normalMap: tex(normalCanvas(hgt, W, H, 2.0), false, ctx.renderer, rep), roughnessMap: ormTex(rough, hgt, W, H, ctx.renderer, rep) };
}

// ------------------------------------------------------------------------- lattice paper windows + lantern silk
/**
 * 1024 x 512 atlas, 4 x 2 cells of 256 px. Top row (v 0.5..1): window lattices 步步锦, 冰裂纹, 方格, 直棂.
 * Bottom row (v 0..0.5): cell 0 = lantern silk (ribs, top/bottom bands). Map = wood bars + paper, emissive = lit paper.
 */
export function makeGlowAtlas(ctx) {
  const AW = 1024, AH = 512, S = 256;
  const r = rng(61);
  const bars = canvas(AW, AH), bg = bars.getContext('2d', { willReadFrequently: true });
  bg.fillStyle = '#000'; bg.fillRect(0, 0, AW, AH);
  bg.fillStyle = '#fff'; bg.strokeStyle = '#fff'; bg.lineCap = 'square';
  const frame = (ox, oy, t = 16) => { bg.fillRect(ox, oy, S, t); bg.fillRect(ox, oy + S - t, S, t); bg.fillRect(ox, oy, t, S); bg.fillRect(ox + S - t, oy, t, S); };
  const line = (ox, oy, pts, w = 7) => { bg.lineWidth = w; bg.beginPath(); bg.moveTo(ox + pts[0][0], oy + pts[0][1]); for (const p of pts.slice(1)) bg.lineTo(ox + p[0], oy + p[1]); bg.stroke(); };
  { const ox = 0, oy = 0; frame(ox, oy);
    for (const k of [0, 1, 2]) { const a = 16 + 26 + k * 30, b = S - a; line(ox, oy, [[a, a], [b, a]]); line(ox, oy, [[a, b], [b, b]]); line(ox, oy, [[a, a + 18], [a, b - 18]]); line(ox, oy, [[b, a + 18], [b, b - 18]]); }
    for (const [x, y] of [[42, 16], [S - 42, 16], [42, S - 16], [S - 42, S - 16]]) line(ox, oy, [[x, y], [x, y + (y < S / 2 ? 26 : -26)]]);
    for (const [x, y] of [[16, 70], [S - 16, 70], [16, S - 70], [S - 16, S - 70]]) line(ox, oy, [[x, y], [x + (x < S / 2 ? 26 : -26), y]]);
    line(ox, oy, [[S / 2, 16], [S / 2, 42]]); line(ox, oy, [[S / 2, S - 16], [S / 2, S - 42]]); line(ox, oy, [[16, S / 2], [42, S / 2]]); line(ox, oy, [[S - 16, S / 2], [S - 42, S / 2]]); }
  { const ox = S, oy = 0; frame(ox, oy);
    const cut = (poly, depth) => {
      if (depth > 4) return;
      let cx = 0, cy = 0; for (const p of poly) { cx += p[0] / poly.length; cy += p[1] / poly.length; }
      const a = r() * Math.PI, dx = Math.cos(a), dy = Math.sin(a);
      const pts = []; const A = [], B = [];
      for (let i = 0; i < poly.length; i++) {
        const p = poly[i], q = poly[(i + 1) % poly.length];
        const sp = (p[0] - cx) * -dy + (p[1] - cy) * dx, sq = (q[0] - cx) * -dy + (q[1] - cy) * dx;
        (sp >= 0 ? A : B).push(p);
        if ((sp >= 0) !== (sq >= 0)) { const t = sp / (sp - sq); const x = [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]; pts.push(x); A.push(x); B.push(x); }
      }
      if (pts.length === 2) { line(ox, oy, pts, 6); cut(A, depth + 1); cut(B, depth + 1); }
    };
    cut([[16, 16], [S - 16, 16], [S - 16, S - 16], [16, S - 16]], 0); }
  { const ox = 2 * S, oy = 0; frame(ox, oy); for (let k = 1; k < 6; k++) { const t = 16 + (S - 32) * k / 6; line(ox, oy, [[t, 16], [t, S - 16]], 6); line(ox, oy, [[16, t], [S - 16, t]], 6); } }
  { const ox = 3 * S, oy = 0; frame(ox, oy); for (let k = 1; k < 9; k++) { const t = 16 + (S - 32) * k / 9; line(ox, oy, [[t, 16], [t, S - 16]], 8); } line(ox, oy, [[16, S * 0.33], [S - 16, S * 0.33]], 7); line(ox, oy, [[16, S * 0.66], [S - 16, S * 0.66]], 7); }
  { const ox = 0, oy = S; bg.fillRect(ox, oy, S, 18); bg.fillRect(ox, oy + S - 18, S, 18); for (let k = 0; k <= 6; k++) { const t = ox + k * S / 6; bg.fillRect(t - 3, oy, 6, S); } }
  const barM = readMask(bars, 0);
  const soft = blur(barM, AW, AH, 1, false);
  const N = noiseSampler(ctx.noiseTexture);
  const col = new Uint8ClampedArray(AW * AH * 4), em = new Uint8ClampedArray(AW * AH * 4);
  for (let y = 0; y < AH; y++) for (let x = 0; x < AW; x++) {
    const i = (y * AW + x) * 4, k = soft[y * AW + x];
    const n1 = N(x * 1.7, y * 1.7, 3), n2 = N(x * 0.3, y * 0.3, 1);
    const silk = y >= S && x < S;
    const cx = (x % S) / S - 0.5, cy = (y % S) / S - 0.5;
    let pr, pg, pb;
    if (silk) { const weave = 0.94 + 0.06 * Math.sin(x * 2.1) * Math.sin(y * 2.3); pr = 0.86 * weave; pg = 0.78 * weave; pb = 0.6 * weave; }
    else { const f = 0.92 + 0.08 * n1; pr = 0.46 * f; pg = 0.43 * f; pb = 0.37 * f; const stain = Math.max(0, n2 - 0.62) * 1.5; pr -= stain * 0.12; pg -= stain * 0.13; pb -= stain * 0.14; }
    const wr = 0.16 + 0.05 * n1, wg = 0.11 + 0.035 * n1, wb = 0.08 + 0.025 * n1;
    const R = pr * (1 - k) + wr * k, G = pg * (1 - k) + wg * k, B = pb * (1 - k) + wb * k;
    col[i] = Math.pow(Math.max(0, R), 1 / 2.2) * 255; col[i + 1] = Math.pow(Math.max(0, G), 1 / 2.2) * 255; col[i + 2] = Math.pow(Math.max(0, B), 1 / 2.2) * 255; col[i + 3] = 255;
    const centre = silk ? 1 - 0.35 * Math.abs(cy * 2) ** 2 : 0.55 + 0.45 * Math.max(0, 1 - Math.hypot(cx, cy) * 1.6);
    const e = (1 - k) * centre * (0.9 + 0.1 * n1);
    em[i] = Math.pow(Math.min(1, e), 1 / 2.2) * 255; em[i + 1] = Math.pow(Math.min(1, e * 0.82), 1 / 2.2) * 255; em[i + 2] = Math.pow(Math.min(1, e * 0.55), 1 / 2.2) * 255; em[i + 3] = 255;
  }
  const mk = (data) => { const c = canvas(AW, AH); const g = c.getContext('2d', { willReadFrequently: true }); const img = g.createImageData(AW, AH); img.data.set(data); g.putImageData(img, 0, 0); return c; };
  const t1 = tex(mk(col), true, ctx.renderer), t2 = tex(mk(em), true, ctx.renderer);
  for (const t of [t1, t2]) t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  return { map: t1, emissive: t2, cells: { silk: [0, 0, 0.25, 0.5] } };
}
