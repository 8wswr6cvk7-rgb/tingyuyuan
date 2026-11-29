// hall_frame — procedural canvas textures for the custom shader family (hfmat.js):
//   黛瓦 fired clay (every roof tile instance), 望砖 underside (yellowed whitewash, lime-pointed joints),
//   砖细 dressed brick, 金山石 granite, 青砖 plinth brick, wrought iron, interior lime plaster, 砖额 inscriptions.
import * as THREE from 'three';
import { rng } from '../../core/util.js';

// tileable value noise --------------------------------------------------------
function makeTNoise(seed, period) {
  const r = rng(seed), g = new Float32Array(period * period);
  for (let i = 0; i < g.length; i++) g[i] = r();
  return (x, y) => {
    const x0 = Math.floor(x), y0 = Math.floor(y), tx = x - x0, ty = y - y0;
    const s = (a, b) => g[(((b % period) + period) % period) * period + (((a % period) + period) % period)];
    const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
    return (s(x0, y0) * (1 - sx) + s(x0 + 1, y0) * sx) * (1 - sy) + (s(x0, y0 + 1) * (1 - sx) + s(x0 + 1, y0 + 1) * sx) * sy;
  };
}
function fbmT(seed, basePeriod, oct = 4) {
  const ns = []; for (let o = 0; o < oct; o++) ns.push(makeTNoise(seed + o * 101, basePeriod << o));
  return (u, v) => { // u,v in [0,1)
    let s = 0, a = 0.5, n = 0;
    for (let o = 0; o < oct; o++) { const p = basePeriod << o; s += a * ns[o](u * p, v * p); n += a; a *= 0.5; }
    return s / n;
  };
}

function canvas(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }
function toTex(c, srgb, aniso) {
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.anisotropy = aniso; t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter;
  t.needsUpdate = true;
  return t;
}
/** height field (Float32 w*h, wrap) -> normal map canvas. strength: height units per pixel scale */
function normalCanvas(hf, w, h, strength) {
  const c = canvas(w, h), ctx = c.getContext('2d', { willReadFrequently: true }), img = ctx.createImageData(w, h), d = img.data;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const xl = (x - 1 + w) % w, xr = (x + 1) % w, yu = (y - 1 + h) % h, yd = (y + 1) % h;
    const dx = (hf[y * w + xr] - hf[y * w + xl]) * 0.5 * strength;
    const dv = -(hf[yd * w + x] - hf[yu * w + x]) * 0.5 * strength;   // canvas y down = -v
    let nx = -dx, ny = -dv, nz = 1; const l = Math.hypot(nx, ny, nz); nx /= l; ny /= l; nz /= l;
    const i = (y * w + x) * 4;
    d[i] = (nx * 0.5 + 0.5) * 255; d[i + 1] = (ny * 0.5 + 0.5) * 255; d[i + 2] = (nz * 0.5 + 0.5) * 255; d[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return c;
}
/**
 * r3b: roughness + height packed like the library ORM (R = AO 1, G = roughness, B = 0, A = height 1 top .. 0 deepest)
 * as a DataTexture (canvas alpha is premultiplied and would wreck G where A is low). The library parallax occlusion
 * (mats.upgrade pom) reads the height from .a. Rows are flipped so v matches the CanvasTexture convention.
 */
function ormTex(rough, hf, w, h, aniso, opts = {}) {
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < w * h; i++) { const v = hf[i]; if (v < lo) lo = v; if (v > hi) hi = v; }
  if (opts.lo !== undefined) lo = opts.lo; if (opts.hi !== undefined) hi = opts.hi;
  const k = 1 / Math.max(1e-6, hi - lo), d = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, j = ((h - 1 - y) * w + x) * 4;
    d[j] = 255; d[j + 1] = Math.max(0, Math.min(255, rough[i] * 255)); d[j + 2] = 0;
    d[j + 3] = Math.max(0, Math.min(255, (hf[i] - lo) * k * 255));
  }
  const t = new THREE.DataTexture(d, w, h, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.NoColorSpace; t.anisotropy = aniso;
  t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return t;
}
function grayCanvas(vals, w, h) {
  const c = canvas(w, h), ctx = c.getContext('2d', { willReadFrequently: true }), img = ctx.createImageData(w, h), d = img.data;
  for (let i = 0; i < w * h; i++) { const v = Math.max(0, Math.min(255, vals[i] * 255)); d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = v; d[i * 4 + 3] = 255; }
  ctx.putImageData(img, 0, 0);
  return c;
}
function rgbCanvas(rgb, w, h) {
  const c = canvas(w, h), ctx = c.getContext('2d', { willReadFrequently: true }), img = ctx.createImageData(w, h), d = img.data;
  for (let i = 0; i < w * h; i++) {
    d[i * 4] = Math.max(0, Math.min(255, rgb[i * 3] * 255)); d[i * 4 + 1] = Math.max(0, Math.min(255, rgb[i * 3 + 1] * 255));
    d[i * 4 + 2] = Math.max(0, Math.min(255, rgb[i * 3 + 2] * 255)); d[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return c;
}
const smooth = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/**
 * 望砖 underside. Texture spans 4 bricks across (U = 0.92 m, end joints under the rafters) and 8 courses
 * down-slope (V = 0.88 m, 0.11 m per course). Old lime whitewash gone ivory-yellow, brushed unevenly so the
 * grey brick shows through in streaks; lime-pointed course joints (whiter, slightly proud, dirty edges).
 * Soot is added per vertex by the module (rising toward the ridge indoors).
 */
export function wangzhuanTextures(aniso = 8) {
  const W = 512, Hh = 512, nU = 4, nV = 8;
  const r = rng(808);
  const n2 = fbmT(23, 16, 3), n4 = fbmT(59, 32, 3), nB = fbmT(67, 64, 2);
  const tones = []; for (let i = 0; i < nU * nV; i++) tones.push([r(), r(), r()]);
  const rgb = new Float32Array(W * Hh * 3), hf = new Float32Array(W * Hh), rough = new Float32Array(W * Hh);
  for (let y = 0; y < Hh; y++) for (let x = 0; x < W; x++) {
    const u = x / W, v = 1 - y / Hh;
    const bu = u * nU, bv = v * nV;
    const ci = Math.floor(bu), cj = Math.floor(bv);
    const fu = bu - ci, fv = bv - cj;
    const t = tones[(cj % nV) * nU + (ci % nU)];
    const dj = Math.min(fv, 1 - fv) * 0.11 + 0.0006 * (n2(u * 3, v) - 0.5);   // metres to the course joint
    const lime = 1 - smooth(0.0010, 0.0019, dj);                              // lime pointing line (faint, dirty)
    const groove = (1 - smooth(0.0019, 0.0038, dj)) * (1 - lime);             // shadowed arris beside it
    // r5 (arch#5 / detail#9): fired grey-buff 望砖 under a thin, long-aged lime wash. No low-frequency blots in the
    // texture any more (the old `thin` patch repeated every 0.92 m = the 'stamped decal'); the broad soot / tone field is
    // world-space (vertex colour + shader), per-brick value / hue in the shader. Only brush-scale detail lives here.
    const fine = n4(u, v), brush = nB(u * 0.25, v * 2.0);                    // brush strokes run along the course
    const thin = smooth(0.58, 0.8, brush * 0.7 + fine * 0.45) * 0.6;         // wash worn thin -> buff-grey brick shows
    const wash = [0.64 + 0.02 * (t[2] - 0.5), 0.605 + 0.02 * (t[2] - 0.5), 0.535 + 0.018 * (t[2] - 0.5)];
    const brick = [0.55, 0.505, 0.445];
    const g = (0.97 + 0.05 * (fine - 0.5)) * (0.98 + 0.04 * t[1]);
    let c = [0, 1, 2].map((k) => (wash[k] * (1 - thin) + brick[k] * thin) * g);
    const edgeU = Math.min(fu, 1 - fu);
    c = c.map((k) => k * (1 - 0.08 * (1 - smooth(0.0, 0.08, edgeU))));       // soot collects at the brick ends
    c = c.map((k) => k * (1 - 0.35 * groove));
    const lc = [0.70, 0.685, 0.64];                                          // pointing: old lime, barely lighter
    c = c.map((k, i) => k * (1 - lime * 0.8) + lc[i] * lime * 0.8);
    const i = y * W + x;
    rgb[i * 3] = c[0]; rgb[i * 3 + 1] = c[1]; rgb[i * 3 + 2] = c[2];
    hf[i] = 0.22 * lime - 0.5 * groove + 0.14 * fine - 0.06 * thin;
    rough[i] = 0.88 + 0.05 * (fine - 0.5) - lime * 0.03;
  }
  return {
    map: toTex(rgbCanvas(rgb, W, Hh), true, aniso),
    normalMap: toTex(normalCanvas(hf, W, Hh, 3.0), false, aniso),
    roughnessMap: ormTex(rough, hf, W, Hh, aniso),
    repeatU: 0.92, repeatV: 0.88,
  };
}

/** 砖细 dressed (rubbed) grey brick: large units 0.30 x 0.15 m, hair-line putty joints. 1.2 m repeat. */
export function zhuanxiTextures(aniso = 8) {
  const W = 1024, Hh = 1024, rep = 1.2, bw = 0.30, bh = 0.15;
  const r = rng(99);
  const n1 = fbmT(3, 8, 4), n2 = fbmT(7, 32, 3);
  const nx = Math.round(rep / bw), ny = Math.round(rep / bh);
  const tones = []; for (let i = 0; i < nx * ny; i++) tones.push(r());
  const rgb = new Float32Array(W * Hh * 3), hf = new Float32Array(W * Hh), rough = new Float32Array(W * Hh);
  for (let y = 0; y < Hh; y++) for (let x = 0; x < W; x++) {
    const u = x / W, v = 1 - y / Hh;
    const row = Math.floor(v * ny), off = (row % 2) * 0.5;
    const cu = u * nx + off, col = Math.floor(cu);
    const fu = cu - col, fv = v * ny - row;
    const d = Math.min(Math.min(fu, 1 - fu) * bw, Math.min(fv, 1 - fv) * bh);   // metres to joint
    // r3: rubbed-brick hairline putty joints (<= 0.8 mm), barely lighter than the brick (was 3-4 mm, 0.62 white)
    const joint = 1 - smooth(0.0002, 0.0011, d);
    const t = tones[(row % ny) * nx + (((col % nx) + nx) % nx)];
    // r5 (arch#9): rubbed 水磨青砖 is a mid, slightly warm grey (albedo ~0.16-0.2 linear, renders ~120-140 sRGB lit), lighter than the roof
    // tiles and close to the 勒脚 brick — not near-black slate (was 0.36 sRGB, slightly blue). Per-brick +-6 %.
    let g = 0.46 * (1 + 0.14 * (t - 0.5)) + 0.03 * (n1(u, v) - 0.5) + 0.015 * (n2(u, v) - 0.5);
    g = g * (1 - joint) + (g + 0.04) * joint;      // putty hairline, barely lighter
    const i = y * W + x;
    rgb[i * 3] = g * 1.03; rgb[i * 3 + 1] = g * 1.0; rgb[i * 3 + 2] = g * 0.955;
    hf[i] = -joint * 0.25 + 0.15 * n2(u * 2, v * 2) - 0.12 * (1 - smooth(0.0, 0.004, d));
    rough[i] = 0.62 + 0.12 * n1(u * 2, v * 2) + 0.1 * joint;
  }
  return {
    map: toTex(rgbCanvas(rgb, W, Hh), true, aniso),
    normalMap: toTex(normalCanvas(hf, W, Hh, 1.6), false, aniso),
    roughnessMap: ormTex(rough, hf, W, Hh, aniso),
    repeat: rep,
  };
}

/**
 * 黛瓦 fired clay for the tile shells (0.5 m repeat, per-tile UV offsets in the shader): reduction-fired blue-grey
 * with firing mottle, forming striations along the tile, pits, lime splashes and a silvery carbon bloom (glossier).
 */
export function clayTextures(aniso = 8) {
  const W = 512, Hh = 512;
  const n1 = fbmT(31, 4, 5), n2 = fbmT(37, 16, 3), n3 = fbmT(43, 64, 2), nS = fbmT(47, 8, 3);
  const r = rng(4242);
  const pitF = new Float32Array(W * Hh);
  for (let p = 0; p < 420; p++) {
    const px = r(), py = r(), rad = 0.6 + r() * 1.8, d = r();
    const cx = px * W, cy = py * Hh;
    for (let yy = Math.floor(cy - rad - 1); yy <= Math.ceil(cy + rad + 1); yy++) for (let xx = Math.floor(cx - rad - 1); xx <= Math.ceil(cx + rad + 1); xx++) {
      const dd = Math.hypot(xx - cx, yy - cy) / rad; if (dd > 1) continue;
      const k = (((yy % Hh) + Hh) % Hh) * W + (((xx % W) + W) % W); pitF[k] = Math.max(pitF[k], (1 - dd * dd) * (0.5 + 0.5 * d));
    }
  }
  const rgb = new Float32Array(W * Hh * 3), rough = new Float32Array(W * Hh), hf = new Float32Array(W * Hh);
  for (let y = 0; y < Hh; y++) for (let x = 0; x < W; x++) {
    const u = x / W, v = 1 - y / Hh;
    const a = n1(u, v), b = n2(u, v), f = n3(u, v);
    const stri = nS(u * 6.0, v * 0.5);
    const bloom = smooth(0.55, 0.75, n1(u + 0.37, v + 0.11));
    const i = y * W + x;
    const pit = pitF[i];
    let g = 0.355 + 0.075 * (a - 0.5) + 0.04 * (b - 0.5) + 0.03 * (f - 0.5) + 0.02 * (stri - 0.5);
    g *= 1 + 0.10 * bloom;
    g *= 1 - 0.2 * pit;
    const blue = 1.0 + 0.035 * (1 - bloom);
    let R = g * 0.985, G = g * 0.995, B = g * 1.02 * blue;
    const splash = 0;
    R = R * (1 - splash) + 0.62 * splash; G = G * (1 - splash) + 0.61 * splash; B = B * (1 - splash) + 0.58 * splash;
    rgb[i * 3] = R; rgb[i * 3 + 1] = G; rgb[i * 3 + 2] = B;
    rough[i] = 0.84 - 0.16 * bloom + 0.06 * (b - 0.5) + 0.08 * pit + 0.05 * splash;
    hf[i] = 0.35 * b + 0.25 * a + 0.22 * stri + 0.1 * f - 0.9 * pit + 0.2 * splash;
  }
  return {
    map: toTex(rgbCanvas(rgb, W, Hh), true, aniso),
    normalMap: toTex(normalCanvas(hf, W, Hh, 1.8), false, aniso),
    roughnessMap: ormTex(rough, hf, W, Hh, aniso),
    repeat: 0.5,
  };
}

/** 金山石 granite: pale grey, black biotite and white feldspar grains, faint parallel chisel tooling along U. 0.6 m repeat. */
export function graniteTextures(aniso = 8) {
  const W = 512, Hh = 512, rep = 0.6;
  const n1 = fbmT(61, 4, 4), n2 = fbmT(67, 128, 1), n3 = fbmT(71, 64, 2), n4 = fbmT(73, 32, 2);
  const rgb = new Float32Array(W * Hh * 3), rough = new Float32Array(W * Hh), hf = new Float32Array(W * Hh);
  for (let y = 0; y < Hh; y++) for (let x = 0; x < W; x++) {
    const u = x / W, v = 1 - y / Hh;
    const big = n1(u, v), gr = n2(u, v), gr2 = n3(u, v), m = n4(u, v);
    const bio = smooth(0.7, 0.78, gr * 0.7 + gr2 * 0.4);
    const fel = smooth(0.62, 0.7, n2(u + 0.5, v + 0.31) * 0.6 + m * 0.5) * (1 - bio);
    const tool = 0.5 + 0.5 * Math.sin((v * rep / 0.009 + 1.3 * (big - 0.5)) * Math.PI * 2);
    let g = 0.53 + 0.05 * (big - 0.5) + 0.035 * (m - 0.5);
    g = g * (1 - bio * 0.8) + 0.3 * bio * 0.8;
    g = g * (1 - fel * 0.6) + 0.64 * fel * 0.6;
    g *= 1 - 0.03 * tool;
    const i = y * W + x;
    rgb[i * 3] = g * 1.0; rgb[i * 3 + 1] = g * 0.995; rgb[i * 3 + 2] = g * 0.985;
    rough[i] = 0.74 + 0.08 * (big - 0.5) - 0.12 * bio + 0.05 * tool;
    hf[i] = 0.25 * tool + 0.2 * gr2 + 0.3 * big - 0.2 * bio;
  }
  return {
    map: toTex(rgbCanvas(rgb, W, Hh), true, aniso),
    normalMap: toTex(normalCanvas(hf, W, Hh, 1.4), false, aniso),
    roughnessMap: ormTex(rough, hf, W, Hh, aniso),
    repeat: rep,
  };
}

/** grey plinth brick: running bond 0.24 x 0.053 m + 0.0095 lime joints (course 0.0625 m), chipped arrises, pits. 1 m repeat. */
export function brickTextures(aniso = 8) {
  const W = 512, Hh = 512, rep = 1.0, bw = 0.25, bh = 0.0625;
  const r = rng(515);
  const n1 = fbmT(81, 8, 4), n2 = fbmT(83, 64, 2), n3 = fbmT(89, 16, 3);
  const nx = Math.round(rep / bw), ny = Math.round(rep / bh);
  const tones = []; for (let i = 0; i < nx * ny; i++) tones.push([r(), r(), r()]);
  const rgb = new Float32Array(W * Hh * 3), hf = new Float32Array(W * Hh), rough = new Float32Array(W * Hh);
  for (let y = 0; y < Hh; y++) for (let x = 0; x < W; x++) {
    const u = x / W, v = 1 - y / Hh;
    const row = Math.floor(v * ny), off = (row % 2) * 0.5;
    const cu = u * nx + off, col = Math.floor(cu);
    const fu = cu - col, fv = v * ny - row;
    const t = tones[(row % ny) * nx + (((col % nx) + nx) % nx)];
    const chip = 0.004 * smooth(0.55, 0.85, n2(u, v));
    const d = Math.min(Math.min(fu, 1 - fu) * bw, Math.min(fv, 1 - fv) * bh) - chip;
    const joint = 1 - smooth(0.0035, 0.0055, d);
    const g = 0.40 + 0.07 * (t[0] - 0.5) + 0.05 * (n1(u, v) - 0.5) + 0.03 * (n2(u, v) - 0.5);
    const warm = (t[1] - 0.5) * 0.03;
    const jg = 0.4 + 0.07 * (n3(u, v) - 0.5);
    const i = y * W + x;
    rgb[i * 3] = (g + warm) * (1 - joint) + jg * 0.98 * joint;
    rgb[i * 3 + 1] = g * (1 - joint) + jg * joint;
    rgb[i * 3 + 2] = (g * 1.035 - warm) * (1 - joint) + jg * 0.95 * joint;
    hf[i] = -joint * 0.55 + 0.18 * n2(u * 2, v * 2) + 0.06 * t[2] - 0.15 * (1 - smooth(0.0, 0.01, d));
    rough[i] = 0.8 + 0.1 * (n1(u * 2, v * 2) - 0.5) + 0.08 * joint;
  }
  return {
    map: toTex(rgbCanvas(rgb, W, Hh), true, aniso),
    normalMap: toTex(normalCanvas(hf, W, Hh, 1.5), false, aniso),
    roughnessMap: ormTex(rough, hf, W, Hh, aniso),
    repeat: rep,
  };
}

/** wrought iron: near-black scale with pitting and rust bloom. 0.25 m repeat. */
export function ironTextures(aniso = 8) {
  const W = 256, Hh = 256, rep = 0.25;
  const n1 = fbmT(91, 4, 4), n2 = fbmT(97, 32, 3);
  const rgb = new Float32Array(W * Hh * 3), rough = new Float32Array(W * Hh), hf = new Float32Array(W * Hh);
  for (let y = 0; y < Hh; y++) for (let x = 0; x < W; x++) {
    const u = x / W, v = 1 - y / Hh;
    const a = n1(u, v), b = n2(u, v);
    const rust = smooth(0.5, 0.7, a * 0.7 + b * 0.4);
    const i = y * W + x;
    const g = 0.16 + 0.04 * (b - 0.5);
    rgb[i * 3] = g * (1 - rust) + 0.36 * rust; rgb[i * 3 + 1] = g * (1 - rust) + 0.2 * rust; rgb[i * 3 + 2] = g * 1.05 * (1 - rust) + 0.11 * rust;
    rough[i] = 0.6 + 0.3 * rust + 0.05 * (b - 0.5);
    hf[i] = 0.5 * b - 0.4 * smooth(0.7, 0.9, b) + 0.2 * rust;
  }
  return {
    map: toTex(rgbCanvas(rgb, W, Hh), true, aniso),
    normalMap: toTex(normalCanvas(hf, W, Hh, 2.0), false, aniso),
    roughnessMap: ormTex(rough, hf, W, Hh, aniso),
    repeat: rep,
  };
}

/**
 * Brush-written glyph mask (white on transparent), r3: the typeset glyph is hand-tilted and skewed, blurred and
 * re-thresholded with a noise-varying level (strokes swell and thin with brush pressure), displaced by a smooth
 * wander field + fine edge roughness, with one dry-brush zone. Returns { c, S } (canvas, size).
 */
function brushMask(ch, font, px, R, o = {}) {
  const pad = Math.ceil(px * 0.22), S = Math.ceil(px + 2 * pad);
  const c = canvas(S, S), g = c.getContext('2d', { willReadFrequently: true });
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.font = `${px}px ${font}`;
  g.save(); g.translate(S / 2 + (R() - 0.5) * px * 0.02, S / 2 + px * 0.03);
  g.rotate((R() - 0.5) * (o.rot ?? 0.05)); g.transform(1, 0, (R() - 0.5) * 0.08, 1, 0, 0);
  g.scale(1 + (R() - 0.5) * 0.06, 1 + (R() - 0.5) * 0.05);
  g.filter = `blur(${Math.max(0.5, px * 0.02).toFixed(2)}px)`;
  g.fillStyle = '#fff'; g.fillText(ch, 0, 0);
  g.restore(); g.filter = 'none';
  const src = g.getImageData(0, 0, S, S).data;
  const A = new Float32Array(S * S); for (let i = 0; i < S * S; i++) A[i] = src[i * 4 + 3] / 255;
  const vn = makeTNoise(Math.floor(R() * 1e6), 64);
  const out = g.createImageData(S, S), od = out.data;
  const wob = px * 0.01, edge = px * 0.004, f1 = 2.6 / px, f2 = 26 / px, ox = R() * 40, oy = R() * 40;
  const dryX = S * (0.3 + 0.4 * R()), dryY = S * (0.3 + 0.4 * R()), dryR = px * (0.15 + 0.15 * R());
  const samp = (x, y) => {
    if (x < 0 || y < 0 || x >= S - 1 || y >= S - 1) return 0;
    const xi = x | 0, yi = y | 0, fx = x - xi, fy = y - yi, k = yi * S + xi;
    return (A[k] * (1 - fx) + A[k + 1] * fx) * (1 - fy) + (A[k + S] * (1 - fx) + A[k + S + 1] * fx) * fy;
  };
  for (let y = 1; y < S - 1; y++) for (let x = 1; x < S - 1; x++) {
    const dx = (vn(x * f1 + ox, y * f1) - 0.5) * 2 * wob + (vn(x * f2 + 7, y * f2 + oy) - 0.5) * 2 * edge;
    const dy = (vn(x * f1 + 13, y * f1 + oy) - 0.5) * 2 * wob + (vn(x * f2 + oy, y * f2 + 3) - 0.5) * 2 * edge;
    const a = samp(x + dx, y + dy);
    if (a < 0.03) continue;
    const th = 0.5 + (vn(x * f1 * 0.8 + 31, y * f1 * 0.8 + 17) - 0.5) * 0.34;
    let m = smooth(th - 0.1, th + 0.1, a);
    const dr = Math.exp(-((x - dryX) ** 2 + (y - dryY) ** 2) / (dryR * dryR));
    if (dr > 0.02) m *= 1 - 0.55 * dr * smooth(0.45, 0.62, vn(x * 0.6 / px * 6 + 3, y * 50 / px + 9));
    const k = (y * S + x) * 4; od[k] = od[k + 1] = od[k + 2] = 255; od[k + 3] = Math.min(255, m * 255);
  }
  g.putImageData(out, 0, 0);
  return { c, S };
}

/**
 * 砖额: a dressed-brick door plaque, r3. Raised (阳文) brush-written 隶书 characters read RIGHT TO LEFT, a small
 * incised 上款 column at the right (date) and 下款 column at the left (signature) with a carved seal under it,
 * thin raised double border. Returns maps for normalised UVs (0..1 over the face, u = 0 at the viewer's left).
 * opts: { shang, xia, seal } TRADITIONAL characters.
 */
export function plaqueTextures(text, aniso = 8, seed = 5, opts = {}) {
  const W = 1024, Hh = 440;
  const R = rng(seed * 7919 + 17);
  const main = canvas(W, Hh), g = main.getContext('2d', { willReadFrequently: true });
  g.fillStyle = '#000'; g.fillRect(0, 0, W, Hh);
  g.strokeStyle = '#fff'; g.lineWidth = 10; g.strokeRect(26, 26, W - 52, Hh - 52);
  g.lineWidth = 4; g.strokeRect(44, 44, W - 88, Hh - 88);
  const FONT_LI = 'LiSu, "隶书", STLiti, STKaiti, KaiTi, serif', FONT_KAI = 'STKaiti, KaiTi, "楷体", serif';
  const chars = [...text];
  const x0 = 170, x1 = W - 170, step = (x1 - x0) / chars.length;
  chars.forEach((ch, i) => {                          // right to left: the first character sits at the right
    const px = 300 * (1 + (R() - 0.5) * 0.05);
    const gl = brushMask(ch, FONT_LI, px, R);
    const cx = x1 - step * (i + 0.5), cy = Hh / 2 + 10 + (R() - 0.5) * 6;
    g.drawImage(gl.c, cx - gl.S / 2, cy - gl.S / 2);
  });
  // incised inscriptions (款) and seal on a second mask: 1 = cut into the face
  const cut = canvas(W, Hh), q = cut.getContext('2d', { willReadFrequently: true });
  q.fillStyle = '#000'; q.fillRect(0, 0, W, Hh);
  const column = (txt, cx, yTop, px) => {
    let y = yTop;
    for (const ch of txt) { const gl = brushMask(ch, FONT_KAI, px, R, { rot: 0.07 }); q.drawImage(gl.c, cx - gl.S / 2, y - gl.S / 2 + px / 2); y += px * 1.04; }
    return y;
  };
  if (opts.shang) column(opts.shang, W - 100, 78, 46);
  let yEnd = 78;
  if (opts.xia) yEnd = column(opts.xia, 100, 92, 44);
  const seal = canvas(W, Hh), sg = seal.getContext('2d', { willReadFrequently: true });   // raised square seal with recessed (白文) characters
  sg.fillStyle = '#000'; sg.fillRect(0, 0, W, Hh);
  if (opts.seal) {
    const s = 58, sx = 100 - s / 2, sy = Math.min(Hh - 70 - s, yEnd + 8);
    sg.fillStyle = '#fff'; sg.fillRect(sx, sy, s, s);
    const sc = [...opts.seal];
    sc.forEach((ch, i) => {   // two characters, right column first
      const gl = brushMask(ch, FONT_KAI, 30, R, { rot: 0.02 });
      sg.globalCompositeOperation = 'destination-out';
      const cx = sx + s * (sc.length > 1 ? (i === 0 ? 0.73 : 0.27) : 0.5);
      sg.drawImage(gl.c, cx - gl.S / 2, sy + s / 2 - gl.S / 2);
      sg.globalCompositeOperation = 'source-over';
    });
  }
  const sharp = g.getImageData(0, 0, W, Hh).data, cutD = q.getImageData(0, 0, W, Hh).data, sealD = sg.getImageData(0, 0, W, Hh).data;
  const c2 = canvas(W, Hh), g2 = c2.getContext('2d', { willReadFrequently: true });
  g2.filter = 'blur(3px)'; g2.drawImage(main, 0, 0);
  const soft = g2.getImageData(0, 0, W, Hh).data;
  const c3 = canvas(W, Hh), g3 = c3.getContext('2d', { willReadFrequently: true });
  g3.filter = 'blur(1.2px)'; g3.drawImage(cut, 0, 0);
  const softC = g3.getImageData(0, 0, W, Hh).data;
  const n1 = fbmT(seed + 101, 8, 4), n2 = fbmT(seed + 103, 64, 2);
  const rgb = new Float32Array(W * Hh * 3), hf = new Float32Array(W * Hh), rough = new Float32Array(W * Hh);
  for (let y = 0; y < Hh; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x, u = x / W, v = y / Hh;
    const m = sharp[i * 4] / 255, ms = soft[i * 4] / 255;
    const kc = cutD[i * 4] / 255, ks = sealD[i * 4] / 255, kcs = softC[i * 4] / 255;
    const halo = Math.max(0, ms - m);                     // dirt collects in the recess around the strokes
    const a = n1(u, v * 0.43), b = n2(u, v * 0.43);
    let gg = 0.45 + 0.05 * (a - 0.5) + 0.03 * (b - 0.5);   // r5 (arch#9): same warm mid-grey 水磨砖 as the 砖细 surrounds
    gg = gg * (1 - m) + (gg + 0.06) * m;                  // worn raised tops slightly lighter
    gg *= 1 - 0.35 * halo;
    gg *= 1 - 0.3 * kc;                                   // grime in the incised 款 strokes
    gg = gg * (1 - ks) + (gg + 0.03) * ks;
    rgb[i * 3] = gg * 1.025; rgb[i * 3 + 1] = gg * 1.0; rgb[i * 3 + 2] = gg * 0.96;
    hf[i] = ms * 1.0 + 0.08 * b - 0.35 * kcs + 0.25 * ks;
    rough[i] = 0.72 - 0.08 * m + 0.1 * halo + 0.08 * kc;
  }
  const map = toTex(rgbCanvas(rgb, W, Hh), true, aniso), normalMap = toTex(normalCanvas(hf, W, Hh, 5.0), false, aniso), roughnessMap = ormTex(rough, hf, W, Hh, aniso);
  for (const t of [map, normalMap, roughnessMap]) { t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping; }
  return { map, normalMap, roughnessMap };
}

/** interior lime plaster: warm white, broad trowel undulation, fine sand grain, faint dust. 1.6 m repeat. */
export function plasterIntTextures(aniso = 8) {
  const W = 512, Hh = 512, rep = 1.6;
  const n1 = fbmT(201, 4, 5), n2 = fbmT(203, 64, 2), n3 = fbmT(207, 12, 3), n4 = fbmT(211, 128, 1);
  const rgb = new Float32Array(W * Hh * 3), hf = new Float32Array(W * Hh), rough = new Float32Array(W * Hh);
  for (let y = 0; y < Hh; y++) for (let x = 0; x < W; x++) {
    const u = x / W, v = 1 - y / Hh;
    const a = n1(u, v), b = n2(u, v), c = n3(u, v), d = n4(u, v);
    // trowel strokes: elongated, overlapping arcs
    const tr = n3(u * 2.0 + 0.3 * Math.sin(v * 12.0), v * 0.7);
    const g = 0.86 + 0.035 * (a - 0.5) + 0.02 * (b - 0.5) + 0.012 * (d - 0.5) - 0.02 * Math.max(0, tr - 0.6);
    const i = y * W + x;
    rgb[i * 3] = g * 1.0; rgb[i * 3 + 1] = g * 0.975; rgb[i * 3 + 2] = g * 0.925;
    hf[i] = 0.5 * c + 0.35 * tr + 0.15 * b + 0.05 * d;
    rough[i] = 0.9 + 0.05 * (b - 0.5);
  }
  return {
    map: toTex(rgbCanvas(rgb, W, Hh), true, aniso),
    normalMap: toTex(normalCanvas(hf, W, Hh, 0.9), false, aniso),
    roughnessMap: ormTex(rough, hf, W, Hh, aniso),
    repeat: rep,
  };
}
