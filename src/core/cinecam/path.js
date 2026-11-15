// =============================================================================
//  cinecam/path.js — camera path math for the 运镜 mode (r4). Pure functions, no THREE state, deterministic.
// =============================================================================
//  * r6: natural cubic spline (C2) through N control points, centripetal knot spacing (alpha 0.5); it passes
//    through every key (r4/r5: centripetal Catmull-Rom, only C1 at the keys: acceleration steps at every key).
//  * Arc-length table: a path is traversed by arc length s in [0, 1], so the speed is the timing curve's
//    speed only (no surging at unevenly spaced keys).
//  * Timing: a raised-cosine velocity ramp in / constant cruise / ramp out (C1 velocity = smooth starts and
//    stops). rampIn / rampOut are fractions of the shot; 0 = start / stop at full speed (cut on motion).
//  * Keyed scalars (focal length, focus, f-number): [[u, value], ...] with u = normalised shot time, smoothstep
//    between keys (every pull is eased).
//  * Handheld drift: sum of incommensurate low-frequency sines per channel (0.05 .. 0.45 Hz), seeded per shot;
//    a pure function of shot time (offline renders can sample sub-frames).

/** seeded PRNG (mulberry32) */
export function prng(seed) {
  let a = (seed >>> 0) || 1;
  return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
export const hashStr = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; };
const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
export const smooth = (x) => { x = clamp01(x); return x * x * (3 - 2 * x); };

// ----------------------------------------------------------------------------- C2 path (r6)
// r6: the r4/r5 centripetal Catmull-Rom was only C1 at its keys (the curvature, i.e. the camera's acceleration and
// the view's angular acceleration, stepped at every key: the 运镜 film showed it as speed jumps of 15-80 % between
// two frames at the knots, e.g. corridor t 4.1 s, moongate 4.7 s, hallpush 9.1 s, nightlattice 7.2 s). Now a
// NATURAL CUBIC SPLINE through the same keys (C2: continuous velocity AND acceleration everywhere), centripetal
// knot spacing (alpha 0.5: |dP| ^ 0.5, the same anti-overshoot choice as before; measured within 0-3.5 cm of
// the r5 camera positions on every shot), and an arc-length inverse that is C1 too (cubic Hermite with the exact
// derivative at every table node, Gauss-Legendre segment lengths) so the speed along the path is exactly the
// timing curve's speed, without the 0.5-1 % per-table-cell ripple of a linear table lookup.
const GL5 = [[0, 0.5688888888888889], [-0.5384693101056831, 0.4786286704993665], [0.5384693101056831, 0.4786286704993665],
  [-0.906179845938664, 0.2369268850561891], [0.906179845938664, 0.2369268850561891]];
function naturalSpline(P, alpha = 0.5) {
  const n = P.length, t = new Float64Array(n);
  for (let i = 1; i < n; i++) t[i] = t[i - 1] + Math.max(1e-4, Math.pow(Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1], P[i][2] - P[i - 1][2]), alpha));
  // second derivatives per coordinate (natural ends: M0 = Mn-1 = 0), tridiagonal (Thomas)
  const M = [0, 1, 2].map((k) => {
    const m = new Float64Array(n); if (n < 3) return m;
    const N = n - 2, a = new Float64Array(N), b = new Float64Array(N), c = new Float64Array(N), d = new Float64Array(N);
    for (let i = 1; i < n - 1; i++) {
      const h0 = t[i] - t[i - 1], h1 = t[i + 1] - t[i], j = i - 1;
      a[j] = h0; b[j] = 2 * (h0 + h1); c[j] = h1; d[j] = 6 * ((P[i + 1][k] - P[i][k]) / h1 - (P[i][k] - P[i - 1][k]) / h0);
    }
    for (let j = 1; j < N; j++) { const w = a[j] / b[j - 1]; b[j] -= w * c[j - 1]; d[j] -= w * d[j - 1]; }
    m[N] = d[N - 1] / b[N - 1];
    for (let j = N - 2; j >= 0; j--) m[j + 1] = (d[j] - c[j] * m[j + 2]) / b[j];
    return m;
  });
  const seg = (T) => { let i = 0; while (i < n - 2 && T > t[i + 1]) i++; return i; };
  function pos(T, out) {
    const i = seg(T), h = t[i + 1] - t[i], A = (t[i + 1] - T) / h, B = 1 - A, h6 = h * h / 6;
    for (let k = 0; k < 3; k++) out[k] = A * P[i][k] + B * P[i + 1][k] + ((A * A * A - A) * M[k][i] + (B * B * B - B) * M[k][i + 1]) * h6;
    return out;
  }
  function speed(T) {   // |dP/dT|
    const i = seg(T), h = t[i + 1] - t[i], A = (t[i + 1] - T) / h, B = 1 - A;
    let s2 = 0;
    for (let k = 0; k < 3; k++) { const d = (P[i + 1][k] - P[i][k]) / h + ((1 - 3 * A * A) * M[k][i] + (3 * B * B - 1) * M[k][i + 1]) * h / 6; s2 += d * d; }
    return Math.sqrt(s2);
  }
  return { t, Tmax: t[n - 1], pos, speed };
}

/**
 * A path through `pts` ([[x,y,z], ...], 1..N points) parameterised by arc length (C2, see above).
 * path.at(s, out) -> [x,y,z] for s in [0,1];  path.length (m)
 */
export function makePath(pts, cellsPerSeg = 128) {
  // consecutive duplicate keys would give a zero-length span: drop them
  const P = [];
  for (const p of pts) { const q = [+p[0], +p[1], +p[2]]; const l = P[P.length - 1]; if (!l || Math.hypot(q[0] - l[0], q[1] - l[1], q[2] - l[2]) > 1e-5) P.push(q); }
  const constant = (out = [0, 0, 0]) => { out[0] = P[0][0]; out[1] = P[0][1]; out[2] = P[0][2]; return out; };
  if (P.length < 2) return { length: 0, at: (s, out) => constant(out), points: P, raw: (u, out) => constant(out) };
  const S = naturalSpline(P);
  // arc-length table: node parameters Tn, cumulative length Sn, |dP/dT| at the nodes
  const N = (P.length - 1) * cellsPerSeg, Tn = new Float64Array(N + 1), Sn = new Float64Array(N + 1), Vn = new Float64Array(N + 1);
  let si = 0;
  for (let j = 0; j <= N; j++) {
    const fj = j / cellsPerSeg, i = Math.min(P.length - 2, Math.floor(fj));   // cellsPerSeg cells inside every key span
    Tn[j] = S.t[i] + (S.t[i + 1] - S.t[i]) * (fj - i);
  }
  for (let j = 0; j <= N; j++) {
    Vn[j] = S.speed(Tn[j]);
    if (j > 0) { const a = Tn[j - 1], b = Tn[j], hm = (b - a) / 2, c = (a + b) / 2; let l = 0; for (const [x, w] of GL5) l += w * S.speed(c + hm * x); si += l * hm; }
    Sn[j] = si;
  }
  const L = si;
  if (!(L > 1e-6)) return { length: 0, at: (s, out) => constant(out), points: P, raw: (u, out) => constant(out) };
  const Tof = (s) => {   // cubic Hermite inverse of the arc length (C1), slopes dT/ds = L / |dP/dT| (Fritsch-Carlson clamp)
    const x = Math.min(1, Math.max(0, s)) * L;
    let lo = 0, hi = N;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (Sn[m] < x) lo = m; else hi = m; }
    const h = Sn[hi] - Sn[lo]; if (!(h > 0)) return Tn[lo];
    const f = (x - Sn[lo]) / h, dT = Tn[hi] - Tn[lo], sec = dT / h;
    const m0 = Math.min(3 * sec, 1 / Math.max(1e-9, Vn[lo])), m1 = Math.min(3 * sec, 1 / Math.max(1e-9, Vn[hi]));
    const f2 = f * f, f3 = f2 * f;
    return (2 * f3 - 3 * f2 + 1) * Tn[lo] + (f3 - 2 * f2 + f) * h * m0 + (-2 * f3 + 3 * f2) * Tn[hi] + (f3 - f2) * h * m1;
  };
  return { length: L, points: P, at: (s, out = [0, 0, 0]) => S.pos(Tof(s), out), raw: (u, out = [0, 0, 0]) => S.pos(Math.min(1, Math.max(0, u / (P.length - 1))) * S.Tmax, out) };
}

// ----------------------------------------------------------------------------- timing
/**
 * Progress s(x) for x = t / duration in [0,1]: raised-cosine velocity ramp over [0, rin], cruise, ramp over
 * [1 - rout, 1]. rin = rout = 0.5 is a full sine ease. Monotone, s(0) = 0, s(1) = 1.
 */
export function easeRamp(x, rin = 0.3, rout = 0.3, holdIn = 0, holdOut = 0) {
  // r6: optional holds (fractions of the shot) before the ramp-in / after the ramp-out: the raised-cosine ramp starts
  // and ends with zero velocity AND zero acceleration, so a hold joins it C2-continuously (a locked-off beat on the
  // subject before a crane, e.g. establish)
  holdIn = Math.max(0, Math.min(0.45, +holdIn || 0)); holdOut = Math.max(0, Math.min(0.45, +holdOut || 0));
  x = clamp01((x - holdIn) / Math.max(1e-6, 1 - holdIn - holdOut));
  // r6: rin + rout <= 1 (was: each <= 0.5) — a short ramp-in with a long ramp-out (rout up to 1 - rin) is a fast crane
  // that settles slowly (establish); identical for every pair with both <= 0.5
  rin = Math.max(0, Math.min(1, rin)); rout = Math.max(0, Math.min(1 - rin, rout));
  const A = 1 - (rin + rout) / 2;
  const rampI = (y, r) => (r <= 0 ? y : (y < r ? y / 2 - (r / (2 * Math.PI)) * Math.sin(Math.PI * y / r) : r / 2 + (y - r)));
  let I;
  if (x <= 1 - rout) I = rampI(x, rin);
  else { const y = 1 - x; I = A - (rout <= 0 ? y : y / 2 - (rout / (2 * Math.PI)) * Math.sin(Math.PI * y / rout)); }
  return Math.min(1, Math.max(0, I / A));
}

/** keyed scalar: number | [[u, v], ...] (u normalised shot time, smoothstep between keys) */
export function keyed(spec, u, fallback) {
  if (spec === undefined || spec === null) return fallback;
  if (typeof spec === 'number') return spec;
  if (!Array.isArray(spec) || !spec.length) return fallback;
  if (u <= spec[0][0]) return spec[0][1];
  for (let i = 0; i < spec.length - 1; i++) {
    const [u0, v0] = spec[i], [u1, v1] = spec[i + 1];
    if (u <= u1) return v0 + (v1 - v0) * smooth((u - u0) / Math.max(1e-6, u1 - u0));
  }
  return spec[spec.length - 1][1];
}

// ----------------------------------------------------------------------------- handheld
/**
 * Deterministic smooth drift. Returns { x, y, z (m), yaw, pitch, roll (rad) } at time t (s), unit amplitude:
 * ~1.2 cm position, ~0.22 deg yaw / pitch, ~0.18 deg roll, plus (r5) a ~0.2 Hz breathing lift (3 mm) + tilt (0.1 deg)
 * (scale by the shot's handheld factor; walking shots use 1.3-1.6 = ~15-25 mm).
 */
export function makeHandheld(seed) {
  const r = prng(seed);
  const chan = (amp) => {
    const c = [];
    for (let i = 0; i < 3; i++) c.push({ f: 0.05 + 0.4 * r() * (i + 1) / 3, p: r() * Math.PI * 2, a: amp / (i + 1.4) });
    return (t) => { let v = 0; for (const s of c) v += s.a * Math.sin(2 * Math.PI * s.f * t + s.p); return v; };
  };
  const D = Math.PI / 180;
  const cx = chan(0.012), cy = chan(0.010), cz = chan(0.012), cyaw = chan(0.22 * D), cpitch = chan(0.20 * D), croll = chan(0.18 * D);
  // r5: a breathing cycle (~4.3 s, operator's chest): a small lift + tilt in phase, slightly irregular
  const bf = 0.21 + 0.04 * r(), bp = r() * Math.PI * 2;
  const breath = (t) => { const a = 2 * Math.PI * bf * t + bp; return Math.sin(a) + 0.25 * Math.sin(2 * a + 1.3); };
  return (t) => { const b = breath(t); return { x: cx(t), y: cy(t) + 0.003 * b, z: cz(t), yaw: cyaw(t), pitch: cpitch(t) + 0.10 * D * b, roll: croll(t) }; };
}

// ----------------------------------------------------------------------------- lens
export const FF_WIDTH_MM = 36;            // focal lengths are full-frame (36 x 24 mm) equivalents, horizontal
export const SCOPE = 2.39;                // the designed frame (letterbox)
/** horizontal FOV (deg) of a full-frame-equivalent focal length */
export const hfovOf = (mm) => 2 * Math.atan(FF_WIDTH_MM / (2 * mm)) * 180 / Math.PI;
/**
 * vertical FOV (deg) for a render aspect: the horizontal FOV is kept for frames up to 2.39:1 (the
 * letterboxed scope frame and the full 16:9 frame share their width); wider frames keep the scope height.
 */
export function vfovOf(mm, aspect) {
  const th = Math.tan(hfovOf(mm) * Math.PI / 360);
  return 2 * Math.atan(th / Math.min(aspect, SCOPE)) * 180 / Math.PI;
}
