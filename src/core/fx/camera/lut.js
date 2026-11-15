// Procedural print-film look as 3D LUTs (display-referred sRGB in -> sRGB out), generated on the CPU
// once at start-up: day / dusk / night variants, blended on the GPU by ctx.env.
// Look (in OkLab / OkLCh, perceptual): gentle S around mid-grey, soft print shoulder (whites never hit
// digital 1.0), faint milky black floor (mist + lens flare), print-dye density (saturated colours a touch
// deeper), gentle highlight desaturation, chroma-neutral overall (the garden stays 鲜润), hue-selective care: warm practicals keep
// their amber, foliage greens lean slightly cooler/jade and calmer, blues calmer; cool shadows, warm-ivory
// highlights (stronger at dusk/night where lamp light should feel warm against the blue hour).
import * as THREE from 'three';

export const LUT_SIZE = 33;

const srgbToLin = (c) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
const linToSrgb = (c) => (c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

function linToOklab(r, g, b) {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
  ];
}
function oklabToLin(L, a, b) {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.2914855480 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
  ];
}
const DEG = Math.PI / 180;
function hueBump(h, centre, width) { // circular gaussian on hue (radians)
  let d = h - centre; d = Math.atan2(Math.sin(d), Math.cos(d));
  return Math.exp(-(d / width) * (d / width));
}

/** Look parameters per variant (all subtle on purpose; the AgX tone map + grade already shape the image).
 *  Chroma budget (review fix, 2026-10-11): the look is chroma-NEUTRAL overall, it only redistributes. Frame chroma
 *  stays within ~+-5 % of fx=none by day and dusk (lamp-lit night close-ups up to ~+9 %: warm practicals); sat
 *  slightly > 1 by day gives back what the softened core contrast (camera.js beforePrepass, a per-channel
 *  power curve) takes from coloured surfaces; warm practicals
 *  gain a little, dusk/night foliage is a touch calmer, highlights/deep shadows desaturate gently like print film.
 *  Split-tone tints only act on near-neutrals (tintNeutral). */
export const LOOKS = {
  day: {
    contrast: 0.10, pivot: 0.60, shoulder: 0.985, toeLift: 0.0006, toeTint: [0.000, -0.001],
    sat: 1.02, satHi: 0.14, satLo: 0.05, density: 0.06,
    warm: 0.04, warmHue: 2 * DEG, green: 1.03, greenHue: 1.0 * DEG, blue: 0.98, red: 1.02,
    shadowTint: [-0.001, -0.0025], highTint: [0.001, 0.003], tintNeutral: 0.02,
  },
  dusk: {
    contrast: 0.11, pivot: 0.58, shoulder: 0.982, toeLift: 0.0006, toeTint: [0.000, -0.0015],
    sat: 1.02, satHi: 0.14, satLo: 0.04, density: 0.06,
    warm: 0.05, warmHue: 3 * DEG, green: 0.98, greenHue: 2.5 * DEG, blue: 0.98, red: 1.0,
    shadowTint: [-0.0005, -0.003], highTint: [0.003, 0.008], tintNeutral: 0.02,
  },
  night: {
    // the core grade already lifts night shadows toward moonlit blue: keep lamp-lit lows warm here
    contrast: 0.08, pivot: 0.55, shoulder: 0.980, toeLift: 0.0004, toeTint: [0.000, -0.001],
    sat: 1.01, satHi: 0.12, satLo: 0.04, density: 0.05,
    warm: 0.06, warmHue: 3 * DEG, green: 0.95, greenHue: 3 * DEG, blue: 0.99, red: 1.0,
    shadowTint: [-0.0005, -0.002], highTint: [0.004, 0.010], tintNeutral: 0.02,
  },
};

/** The look as a function: sRGB display (0..1) -> sRGB display. */
export function lookFn(P) {
  return (R, G, B) => {
    let r = srgbToLin(R), g = srgbToLin(G), b = srgbToLin(B);
    let [L, a, bb] = linToOklab(r, g, b);
    // --- tone: gentle S around the pivot (endpoints fixed), then a soft print shoulder
    const w = 1 - Math.pow(Math.abs(2 * L - 1), 2.2);
    L = L + P.contrast * (L - P.pivot) * w;
    const k0 = 0.80;                                   // shoulder: slope-continuous, white lands exactly on P.shoulder
    if (L > k0) { const x = Math.min(1, (L - k0) / (1 - k0)), q = (1 - k0) / (P.shoulder - k0); L = k0 + (P.shoulder - k0) * (1 - Math.pow(1 - x, q)); }
    // --- colour in LCh
    let C = Math.hypot(a, bb), h = Math.atan2(bb, a);
    const warmW = hueBump(h, 62 * DEG, 26 * DEG), greenW = hueBump(h, 138 * DEG, 30 * DEG);
    const blueW = hueBump(h, 250 * DEG, 38 * DEG), redW = hueBump(h, 25 * DEG, 16 * DEG);
    let cs = P.sat;
    cs *= 1 + P.warm * warmW;
    cs *= 1 + (P.green - 1) * greenW;
    cs *= 1 + (P.blue - 1) * blueW;
    cs *= 1 + (P.red - 1) * redW;
    cs *= 1 - P.satHi * smooth(0.72, 1.0, L);         // highlights desaturate like print film
    cs *= 1 - P.satLo * (1 - smooth(0.05, 0.40, L));  // deep shadows lose chroma
    C *= cs;
    h += P.warmHue * warmW + P.greenHue * greenW;
    // dye density: saturated colours print a little deeper
    L -= P.density * C * (1 - smooth(0.85, 1.0, L));
    a = C * Math.cos(h); bb = C * Math.sin(h);
    // split tone (cool shadows / warm-ivory highlights), weighted around the tonal range. A grader's tint acts on
    // the near-neutrals: colours whose chroma points AGAINST a tint (warm wood / lantern red under the cool
    // shadow tint) are left alone instead of being pulled toward grey (P.tintNeutral = opposing chroma at which
    // the tint is fully faded; 0 = tint everything)
    const tn = P.tintNeutral || 0, a0 = a, b0 = bb;
    const fade = (t) => {
      const n = Math.hypot(t[0], t[1]);
      if (tn <= 0 || n < 1e-9) return 1;
      return 1 - smooth(tn * 0.25, tn, Math.max(0, -(a0 * t[0] + b0 * t[1]) / n));
    };
    const fs = fade(P.shadowTint), fh = fade(P.highTint);
    const ws = (1 - smooth(0.12, 0.62, L)) * fs, wh = smooth(0.50, 0.85, L) * (1 - smooth(0.90, 1.0, L)) * fh; // true whites stay neutral
    a += P.shadowTint[0] * ws + P.highTint[0] * wh;
    bb += P.shadowTint[1] * ws + P.highTint[1] * wh;
    // cool print blacks (tint fades out above the deep shadows)
    const wt = (1 - smooth(0.0, 0.3, L)) * fade(P.toeTint);
    a += P.toeTint[0] * wt; bb += P.toeTint[1] * wt;
    [r, g, b] = oklabToLin(Math.max(L, 0), a, bb);
    // soft gamut handling: pull out-of-range colours toward their luminance instead of clipping hue
    const Y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const mn = Math.min(r, g, b);
    if (mn < 0) { const t = Y / Math.max(Y - mn, 1e-6); r = Y + (r - Y) * t; g = Y + (g - Y) * t; b = Y + (b - Y) * t; }
    // black floor: veiling flare / misty print base = a small constant in linear light
    const fl = P.toeLift;
    r = fl + clamp(r, 0, 1) * (1 - fl); g = fl + clamp(g, 0, 1) * (1 - fl); b = fl + clamp(b, 0, 1) * (1 - fl);
    return [linToSrgb(r), linToSrgb(g), linToSrgb(b)];
  };
}

function fillData(data, P, N) {
  const f = lookFn(P);
  const toH = THREE.DataUtils.toHalfFloat;
  let i = 0;
  for (let z = 0; z < N; z++) for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const o = f(x / (N - 1), y / (N - 1), z / (N - 1));
    data[i++] = toH(o[0]); data[i++] = toH(o[1]); data[i++] = toH(o[2]); data[i++] = toH(1);
  }
  return data;
}

/** Recompute an existing LUT texture in place (look tuning at runtime). */
export function fillLUT(t, P) {
  const N = t.image.width;
  fillData(t.image.data, P, N);
  t.needsUpdate = true;
  return t;
}

export function buildLUT(P, N = LUT_SIZE) {
  const data = fillData(new Uint16Array(N * N * N * 4), P, N);
  const t = new THREE.Data3DTexture(data, N, N, N);
  t.type = THREE.HalfFloatType; t.format = THREE.RGBAFormat;
  t.minFilter = t.magFilter = THREE.LinearFilter;
  t.wrapS = t.wrapT = t.wrapR = THREE.ClampToEdgeWrapping;
  t.generateMipmaps = false; t.unpackAlignment = 1;
  t.needsUpdate = true;
  return t;
}
