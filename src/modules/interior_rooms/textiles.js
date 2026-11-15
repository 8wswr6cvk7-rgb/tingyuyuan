// Cloth geometry: bed curtains (帐幔) gathered on hooks, cloth draped over bars (robe, towel),
// soft rounded boxes (mattress 褥, folded quilt 被, pillow 枕).
import * as THREE from 'three';
import { noise } from '../../core/util.js';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';

const sm = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

function gridGeo(nu, nv, fn, uvScale = [1, 1]) {
  const pos = [], uv = [], idx = [];
  for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) {
    const u = i / nu, v = j / nv; const p = fn(u, v);
    pos.push(p[0], p[1], p[2]); uv.push((p[3] ?? u) * uvScale[0], (p[4] ?? (1 - v)) * uvScale[1]);
  }
  const R = nu + 1;
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) { const a = j * R + i, b = a + R; idx.push(a, b, a + 1, b, b + 1, a + 1); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx); g.computeVertexNormals();
  return g;
}

/**
 * Curtain hanging from a rail along +X (x from 0..W) at y=0, dropping to y=-H, hanging in the XY plane
 * (folds in Z). gather: 0 = hanging free, 1 = drawn to x=gatherX and tied at height tieV (fraction of H).
 * The cloth conserves its width: compressed zones get deeper folds.
 */
export function curtain(o) {
  const W = o.W, H = o.H, N = o.folds ?? 9, gather = o.gather ?? 0, tieV = o.tieV ?? 0.5;
  const gx = o.gatherX ?? 0, seed = o.seed ?? 1, out = o.out ?? 1;   // out: +1 swag toward +Z
  const nu = o.nu ?? 72, nv = o.nv ?? 40;
  const bunchW = o.bunchW ?? 0.07;
  const leftBunch = gx < W / 2;
  const gw = (v) => {           // how much of the width is pinched toward the tie at height v
    let g = v <= tieV ? sm(0, tieV, v) ** 1.25 : 1 - (o.flare ?? 0.22) * sm(tieV, 1, v);   // gentle flare below the tie
    return g * gather;
  };
  const xAt = (u, v) => {
    const xFree = u * W;
    // top bunches on the rail toward the gathered side
    const xTopG = leftBunch ? u * (gx + 0.12) : (gx - 0.12) + u * (W - gx + 0.12);
    const xTop = xFree + (xTopG - xFree) * gather;
    const xTie = gx + (u - 0.5) * bunchW;
    return xTop + (xTie - xTop) * gw(v);
  };
  const pos = (u, v) => {
    const x = xAt(u, v);
    const du = 1e-3;
    const comp = Math.min(1, Math.abs(xAt(Math.min(1, u + du), v) - x) / (du * W) + 1e-3);
    const per = W / N;
    const amp = Math.min(o.maxAmp ?? 0.045, 0.22 * per * Math.sqrt(Math.max(0, 1 / comp - 1)) + (o.fullness ?? 0.03));
    const ph = noise.noise2(u * 3 + seed, v * 0.7) * 0.8;
    let z = amp * Math.sin(u * N * Math.PI * 2 + ph + v * 0.6) * (0.6 + 0.4 * (1 - Math.abs(v - tieV)));
    // swag: gathered cloth bellies out above & below the tie
    z += out * gather * (0.035 * Math.sin(Math.PI * Math.min(1, v / tieV)) + 0.012 * sm(tieV, 1, v)) * (1 - Math.abs(u - 0.5));
    z += 0.006 * noise.noise2(u * 9 + seed * 3, v * 5);
    const y = -v * H * (1 - 0.05 * gather * Math.abs(u - 0.5));
    return [x, y, z, u * W, (1 - v) * H];
  };
  return gridGeo(nu, nv, pos);
}

// --------------------------------------------------------------------------------- bed curtains 帐幔
/** Irregular pleat field: phase/amplitude wander so folds are 3-5 cm deep and never evenly spaced. */
function pleat(xc, seed, fpm) {
  // wavelength wanders +-35 % (folds bunch and spread), amplitude per fold 0.55..1.25
  const ph = 2 * Math.PI * fpm * xc + 3.2 * noise.noise2(xc * 1.3 + seed, 0.37) + 1.1 * noise.noise2(xc * 4.1 + seed * 3.1, 1.9) + 0.35 * noise.noise2(xc * 11 + seed, 5.5);
  const amp = 0.55 + 0.7 * (0.5 + 0.5 * noise.noise2(xc * 2.3 + seed * 7.7, 4.2));
  return [ph, amp];
}
/** Pleat profile: rounded outer bulges, tighter inner creases (not a pure sine). */
const fold = (ph) => Math.sin(ph) + 0.22 * Math.sin(2 * ph + 0.9);

/**
 * One half of the bed's front curtain (帐门) hooked back to a door post.
 * Local frame: the rail runs along X at y = 0 in the plane z = 0, +z faces the room. The top edge is sewn along the
 * rail from x0 (outer edge, at the corner post) to x1 (inner edge, at the centre). Every thread runs from the rail to
 * the tie (tx, ty < 0, tz) on a sagging curve (the swag), all threads gathered into a bunch bunchW wide, and then
 * falls to the hem. Threads have equal length, so those with a longer path to the hook end higher: the hem lifts
 * toward the opening exactly like a real tied-back curtain. Folds deepen where the cloth is compressed.
 */
/**
 * r5: cross-section of the gathered bunch at depth d (m) below the tie, as a smooth centripetal Catmull-Rom curve
 * (x, z offsets from the tie centre). The cloth is gathered into a soft C that wraps from the outer side (toward the
 * corner post) round the room side to the inner side and curls a little behind at both ends; 7-10 rounded lobes of
 * irregular depth (2-3 cm wide), never knife-edged. Below the tie the bunch opens (flare), its lobes deepen and the C
 * turns slowly as it falls. Sampled by arc length, so cloth thread u always sits at the same fraction of the curve.
 */
function bunchProfile(seed, side, R0, o = {}) {
  let s = (seed * 9301 + 49297) % 233280; const rnd = () => { s = (s * 9301 + 49297) % 233280; return s / 233280; };
  const lobes = o.lobes ?? 9, nc = 2 * lobes + 1;
  const amp = [], ph = [];
  for (let k = 0; k < nc; k++) { amp.push(0.75 + 0.5 * rnd()); ph.push(rnd() - 0.5); }
  const a0 = -0.28 * Math.PI, a1 = 1.28 * Math.PI;
  return (d) => {
    const fl = sm(0, 0.65, d), R = R0 * (1 + (o.bunchFlare ?? 0.85) * fl);
    const rip = (o.ripple ?? 0.26) * (1 + 0.35 * fl);
    const turn = side * 0.22 * fl + 0.05 * noise.noise2(seed * 1.7, d * 2.2);
    const pts = [];
    for (let k = 0; k < nc; k++) {
      const t = k / (nc - 1);
      const a = a0 + (a1 - a0) * (t + 0.012 * ph[k]) + turn;
      const tuck = 1 - 0.3 * Math.pow(Math.abs(2 * t - 1), 3);              // the two cloth edges curl inward
      const r = R * tuck * (1 + (k % 2 ? -1 : 1) * rip * amp[k] * (k === 0 || k === nc - 1 ? 0.3 : 1));
      // the bunch is flatter front-to-back (pressed between the hook and the post) and opens mostly sideways as it falls
      pts.push(new THREE.Vector3(-side * Math.cos(a) * r * 1.12, 0, Math.sin(a) * r * 0.6 * (1 + 0.45 * fl) / (1 + (o.bunchFlare ?? 0.85) * fl)));
    }
    return new THREE.CatmullRomCurve3(pts, false, 'centripetal', 0.5);
  };
}

export function tiedCurtain(o) {
  const { x0, x1, tx, ty } = o; const tz = o.tz ?? 0.03;
  const side = Math.sign(x1 - x0) || 1;
  const width = Math.abs(x1 - x0) * (o.fullness ?? 1.4);
  const nu = o.nu ?? 160, nv = o.nv ?? 120;
  const bunch = o.bunchW ?? 0.09, seed = o.seed ?? 1, fpm = o.foldsPerM ?? 10;
  const hemY = o.hemY ?? (ty * 2);
  // r5: the bunch is a smooth gathered profile (bunchProfile), not threads laid side by side on a line with
  // accordion pleats (those made knife folds whose hems ended at different heights: white stair-steps)
  const prof = bunchProfile(seed, side, o.bunchR ?? bunch * 0.36, o);
  const profAt = new Map();
  const curveAt = (d) => { const q = Math.round(Math.max(0, d) * 400) / 400; let c = profAt.get(q); if (!c) { c = prof(q); profAt.set(q, c); } return c; };
  const c0 = curveAt(0), _p = new THREE.Vector3();
  const th = [];
  for (let i = 0; i <= nu; i++) {
    const u = i / nu;
    const T = [x0 + (x1 - x0) * u, 0, 0];
    c0.getPointAt(u, _p);
    const K = [tx + _p.x, ty, tz + _p.z];
    const dx = Math.abs(K[0] - T[0]);
    const sag = Math.min(0.55 * dx * dx + 0.05 * dx, -ty * 0.42);
    const C = [(T[0] + K[0]) / 2, Math.max((T[1] + K[1]) / 2 - sag, K[1] + 0.05), (T[2] + K[2]) / 2 + (o.belly ?? 0.035) * (0.3 + 0.7 * Math.min(1, dx / 0.4))];
    const pts = [], acc = [0]; let L = 0;
    for (let k = 0; k <= 32; k++) {
      const s = k / 32, a = (1 - s) * (1 - s), b = 2 * s * (1 - s), c = s * s;
      pts.push([a * T[0] + b * C[0] + c * K[0], a * T[1] + b * C[1] + c * K[1], a * T[2] + b * C[2] + c * K[2]]);
      if (k) { L += Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1], pts[k][2] - pts[k - 1][2]); acc.push(L); }
    }
    th.push({ u, K, pts, acc, Lup: L });
  }
  const Lmin = Math.min(...th.map((t) => t.Lup));
  const H = Lmin + (ty - hemY);                                     // the shortest-path thread just reaches the hem line
  const flare = o.flare ?? 0.07;
  const P = [];                                                     // base positions [j][i]
  for (let j = 0; j <= nv; j++) {
    const row = [];
    for (let i = 0; i <= nu; i++) {
      const t = th[i], s = (j / nv) * H;
      if (s <= t.Lup) {
        let k = 1; while (k < t.acc.length - 1 && t.acc[k] < s) k++;
        const f = (s - t.acc[k - 1]) / Math.max(1e-6, t.acc[k] - t.acc[k - 1]);
        const a = t.pts[k - 1], b = t.pts[k];
        row.push([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f, s]);
      } else {
        const d = s - t.Lup;                                         // below the tie: the gathered bunch falls and opens
        curveAt(d).getPointAt(t.u, _p);
        const sway = 0.01 * noise.noise2(seed * 2.9, d * 1.6) * sm(0, 0.4, d);
        row.push([o.tx + _p.x + sway, ty - d, tz + _p.z + 0.008 * sm(0, 0.6, d), s]);
      }
    }
    P.push(row);
  }
  void flare;
  // pleats on the swag: amplitude from the local compression of the cloth (cloth width per actual width), faded
  // out toward the tie, where the gathered profile carries the folds (no accordion of knife folds at the bunch)
  const pos = [], uv = [], idx = [];
  const du = width / nu;
  for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) {
    const p = P[j][i];
    const a = P[j][Math.max(0, i - 1)], b = P[j][Math.min(nu, i + 1)];
    const actual = Math.max(1e-4, Math.hypot(b[0] - a[0], b[2] - a[2]) / ((Math.min(nu, i + 1) - Math.max(0, i - 1)) || 1));
    const comp = Math.max(1, du / actual);
    const xc = (i / nu) * width;
    const [ph, am] = pleat(xc, seed, fpm);
    const wv = 1 - sm(0.5, 0.93, p[3] / th[i].Lup);
    const A = Math.min(o.maxAmp ?? 0.032, (o.baseAmp ?? 0.006) + 0.019 * Math.sqrt(comp - 1)) * am * wv;
    const crinkle = 0.0018 * noise.noise2(xc * 23 + seed, p[3] * 17);
    pos.push(p[0] - side * Math.cos(ph) * A * 0.18, p[1], p[2] + fold(ph) * A + crinkle * (0.4 + 0.6 * wv));
    uv.push(xc, H - p[3]);
  }
  const R = nu + 1;
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) { const a = j * R + i, b = a + R; idx.push(a, b, a + 1, b, b + 1, a + 1); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx); g.computeVertexNormals();
  g.userData.H = H;
  // r5 hem: the gauze turned up (a second layer of the same gauze over the last ~2.2 cm, offset along the normal,
  // merged with the curtain itself, so the hem is denser cloth, not an opaque white block) + a 2 mm rolled edge
  // (a smooth tube along the bottom row: one continuous turned band, no steps)
  {
    const k = Math.max(1, Math.round(0.022 / (H / nv))), hp = [], hu = [], hi = [];
    const nrm = g.attributes.normal.array;
    for (let j = nv - k; j <= nv; j++) for (let i = 0; i <= nu; i++) {
      const q = (j * R + i) * 3;
      hp.push(pos[q] + nrm[q] * 0.0007, pos[q + 1] + nrm[q + 1] * 0.0007, pos[q + 2] + nrm[q + 2] * 0.0007);
      hu.push(uv[(j * R + i) * 2] + 0.37, (j - nv + k) / k * 0.022);
    }
    for (let j = 0; j < k; j++) for (let i = 0; i < nu; i++) { const a = j * R + i, b = a + R; hi.push(a, b, a + 1, b, b + 1, a + 1); }
    const h = new THREE.BufferGeometry();
    h.setAttribute('position', new THREE.Float32BufferAttribute(hp, 3)); h.setAttribute('uv', new THREE.Float32BufferAttribute(hu, 2));
    h.setIndex(hi); h.computeVertexNormals();
    g.userData.hemBand = h;
    const rr = o.hemR ?? 0.0021, edge = [];
    for (let i = 0; i <= nu; i++) { const q = (nv * R + i) * 3; edge.push([pos[q], pos[q + 1] + rr * 0.8, pos[q + 2]]); }
    let L = 0; for (let i = 1; i < edge.length; i++) L += Math.hypot(edge[i][0] - edge[i - 1][0], edge[i][1] - edge[i - 1][1], edge[i][2] - edge[i - 1][2]);
    g.userData.hemRoll = { pts: edge, r: rr, segs: Math.min(600, Math.ceil(L / 0.0025)) };
  }
  return g;
}

/**
 * Straight panel of the 帐 (ends, back): hangs from ties along the top frame (small scallops between the ties),
 * irregular 3-5 cm pleats, hem tucked at the mattress with a slight sag and waver. x 0..W along the rail at y = 0.
 */
export function hangingPanel(o) {
  const Wd = o.W, H = o.H, nu = o.nu ?? Math.ceil(Wd * 110), nv = o.nv ?? 60, seed = o.seed ?? 5, fpm = o.foldsPerM ?? 9;
  const width = Wd * (o.fullness ?? 1.25), tie = o.tieEvery ?? 0.24;
  const f = (u, v) => {
    const x = u * Wd, xc = u * width;
    let [ph, am] = pleat(xc, seed, fpm);
    // r3: folds are not ruled lines: they drift sideways down the drop, fade in and out, and open (flare) toward the hem
    ph += 1.1 * noise.noise2(xc * 1.7 + seed * 2.3, v * 1.4) * v + 0.35 * noise.noise2(xc * 5.3 + seed, v * 3.1);
    am *= 0.62 + 0.55 * (0.5 + 0.5 * noise.noise2(xc * 3.1 + seed * 5.1, v * 2.2 + 7.7));
    const A = (o.amp ?? 0.016) * am * (0.7 + 0.4 * sm(0, 0.5, v)) * (1 + 0.45 * sm(0.7, 1, v));
    const tt = (x / tie) % 1, scallop = 0.016 * Math.sin(Math.PI * tt) * (1 - sm(0, 0.12, v));
    // sag between the ties carries a little way down as soft diagonal drape
    const swag = 0.006 * Math.sin(Math.PI * tt) * sm(0.0, 0.2, v) * (1 - sm(0.2, 0.45, v));
    const sag = (o.hemSag ?? 0.012) * Math.sin(Math.PI * u) * sm(0.85, 1, v) + 0.004 * noise.noise2(u * 9 + seed, 3.3) * sm(0.9, 1, v);
    const y = -scallop - v * (H - scallop) - sag;
    const z = fold(ph) * A + 0.0022 * noise.noise2(xc * 23 + seed, v * H * 17) + (o.belly ?? 0.01) * Math.sin(Math.PI * v) + swag;
    return [x - Math.cos(ph) * A * 0.15, y, z, xc, H - v * H];
  };
  const g = gridGeo(nu, nv, f);
  // sewn hem: the gauze turned up twice (opaque-looking 2 cm band) following the cloth
  const hv = Math.min(0.2, 0.022 / H);
  g.userData.hem = gridGeo(nu, 2, (u, t) => { const p = f(u, 1 - hv * (1 - t)); return [p[0], p[1], p[2] + 0.0005, p[3], t]; });
  return g;
}

/**
 * Cloth hanging over a horizontal bar along X at origin (y=0), both faces (front +Z, back -Z).
 * drop(x, side) -> hanging length at x. width W (x from -W/2..W/2). Returns [front, back] geometries
 * with a .sample(x, sv, side) helper for adding trims that follow the cloth.
 */
export function drapeOverBar(o) {
  const W = o.W, drop = o.drop, barR = o.barR ?? 0.022, seed = o.seed ?? 3;
  const nu = o.nu ?? 70, nv = o.nv ?? 36;
  const foldK = o.foldK ?? 1, belly = o.belly ?? 1;
  const wrapLen = barR * Math.PI / 2;
  const sample = (x0, sv, side) => {
    let y, z;
    if (sv < wrapLen) { const t = sv / barR; y = Math.cos(t) * (barR + 0.003); z = side * Math.sin(t) * (barR + 0.003); }
    else { y = -(sv - wrapLen); z = side * (barR + 0.003); }
    const h = Math.max(0, sv - wrapLen);
    // vertical folds: amplitude grows with the hanging length, wandering frequency
    const amp = (0.004 + 0.03 * sm(0.03, 0.9, h)) * foldK;
    const ph = x0 * (16 + 5 * noise.noise2(seed, side)) + 2.2 * noise.noise2(x0 * 2.5 + seed, h * 0.8 + side * 3);
    const fold = Math.sin(ph) * amp + noise.noise2(x0 * 9 + seed * 2 + side, h * 2.5) * amp * 0.45;
    // belly: the cloth falls slightly away from the rail, more toward the hem and the middle
    const bel = belly * 0.035 * sm(0.05, 1.0, h) * (1 - Math.pow(2 * x0 / W, 2) * 0.6);
    z += side * (bel + fold);
    // folds draw the cloth in a little sideways
    const x = x0 - Math.cos(ph) * amp * 0.35 + noise.noise2(x0 * 3, h * 2 + seed) * 0.006 * h;
    return [x, y, z];
  };
  const faces = [];
  for (const side of [1, -1]) {
    faces.push(gridGeo(nu, nv, (u, v) => {
      const x0 = -W / 2 + u * W;
      const sv = v * drop(x0, side);
      const p = sample(x0, sv, side);
      return [p[0], p[1], p[2], x0, -sv];
    }, [1, 1]));
  }
  faces.sample = sample;
  return faces;
}

/** Narrow trim strip following a cloth surface along a path of [x, sv] points (width w, lifted dz). */
export function clothTrim(sample, path, side, w = 0.04, lift = 0.004, n = 40) {
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n * (path.length - 1); const k = Math.min(path.length - 2, Math.floor(t)); const f = t - k;
    pts.push([path[k][0] + (path[k + 1][0] - path[k][0]) * f, path[k][1] + (path[k + 1][1] - path[k][1]) * f]);
  }
  const pos = [], uv = [], idx = [];
  for (let i = 0; i <= n; i++) {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(n, i + 1)];
    let tx = b[0] - a[0], ts = b[1] - a[1]; const L = Math.hypot(tx, ts) || 1; tx /= L; ts /= L;
    const nx = -ts, ns = tx; // perpendicular in (x, sv) space
    for (const s of [-1, 1]) {
      const p = sample(pts[i][0] + nx * s * w / 2, Math.max(0, pts[i][1] + ns * s * w / 2), side);
      pos.push(p[0], p[1], p[2] + side * lift); uv.push(i / n, s > 0 ? 1 : 0);
    }
  }
  for (let i = 0; i < n; i++) { const a = i * 2; if (side > 0) idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); else idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx); g.computeVertexNormals();
  return g;
}

/** Soft rounded box (mattress, quilt, pillow). bulge: top/bottom puffiness. sag: centre sag on top. */
export function softBox(w, h, d, o = {}) {
  const r = Math.min(o.r ?? h * 0.45, h / 2 - 1e-4, w / 2, d / 2);
  const nx = o.nx ?? 24, ny = o.ny ?? 6, nz = o.nz ?? 16;
  let g = new THREE.BoxGeometry(w, h, d, nx, ny, nz);
  g.deleteAttribute('uv'); g.deleteAttribute('normal');
  g = mergeVertices(g, 1e-6);
  const p = g.attributes.position; const hx = w / 2 - r, hy = h / 2 - r, hz = d / 2 - r;
  const seed = o.seed ?? 1;
  for (let i = 0; i < p.count; i++) {
    let x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const qx = Math.max(-hx, Math.min(hx, x)), qy = Math.max(-hy, Math.min(hy, y)), qz = Math.max(-hz, Math.min(hz, z));
    let dx = x - qx, dy = y - qy, dz = z - qz; const L = Math.hypot(dx, dy, dz) || 1;
    x = qx + dx / L * r; y = qy + dy / L * r; z = qz + dz / L * r;
    const ux = x / (w / 2), uz = z / (d / 2);
    const inner = (1 - ux * ux) * (1 - uz * uz);
    if (o.bulge) y *= 1 + o.bulge * inner;
    if (o.pinch) { const e = Math.max(Math.abs(ux), Math.abs(uz)); y *= 1 - o.pinch * sm(0.75, 1, e); }
    if (o.sag && y > 0) y -= o.sag * inner;
    // r3: a sat-in dent (cushion centre / pillow hollow), off-centre and soft-edged
    if (o.dent && y > 0) { const ex = (ux - (o.dentX ?? 0.08)) / (o.dentR ?? 0.55), ez = (uz - (o.dentZ ?? -0.05)) / (o.dentR ?? 0.55); y -= o.dent * Math.exp(-(ex * ex + ez * ez) * 2.2) * (h / 2); }
    const wr = o.wrinkle ?? 0.004;
    const n = noise.noise3(x * 6 + seed, y * 6, z * 6) * wr;
    // finer creases on the faces (ridged noise: sharp folds, soft valleys), strongest on the top
    const cr = (1 - Math.abs(noise.noise3(x * 19 + seed * 3, y * 9, z * 23))) ** 3 * wr * 0.9 + noise.noise3(x * 47, y * 31 + seed, z * 43) * wr * 0.25;
    p.setXYZ(i, x + n, y + n * 0.6 + (y > 0 ? cr : -cr * 0.3), z + n);
  }
  g.computeVertexNormals();
  // metre UVs projected from top
  const uv = new Float32Array(p.count * 2); for (let i = 0; i < p.count; i++) { uv[i * 2] = p.getX(i) + (o.uo || 0); uv[i * 2 + 1] = p.getZ(i) + p.getY(i) * 0.5; }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return g;
}

/**
 * Quilt (被) spread over the mattress, its head edge turned back to show the lining, one corner turned further.
 * Local frame: mattress top at y = 0, the quilt covers x0..x1 (x1 past the foot drops over the end), z0..z1 across
 * the mattress (it hangs over both sides by `hang`). Returns { cover, lining, roll } geometries (metre uvs).
 */
export function spreadQuilt(o) {
  const { x0, x1, z0, z1 } = o; const t = o.t ?? 0.03, hang = o.hang ?? 0.07, seed = o.seed ?? 3;
  const zn = (z) => (z - z0) / (z1 - z0);
  const xf = (z) => x0 + (o.corner ?? 0.16) * 0.7 * sm(0.45, 1, zn(z));              // fold line (diagonal at the turned corner)
  const flap = (z) => (o.turn ?? 0.11) + (o.corner ?? 0.16) * sm(0.45, 1, zn(z));     // turned-back flap width
  const D = z1 - z0 + 2 * hang;
  const nu = o.nu ?? 70, nv = o.nv ?? 50;
  const out = (k) => 0.014 * sm(0, 0.03, k) + 0.08 * k;                             // cloth rolls over the edge, then hangs
  const fall = (k) => Math.max(0, k - 0.75 * Math.min(k, 0.024));
  // r3b: slept in: drag folds radiating from where the sleeper pushed the quilt back (ridges of 0.6-1.4 cm, a few cm
  // wide, tapering along their length) and a long soft hump where the legs lay; never a flat sheet
  const hf = (k) => { const v = Math.sin(seed * 12.9898 + k * 78.233) * 43758.5453; return v - Math.floor(v); };
  const folds = [];
  for (let k = 0; k < (o.folds ?? 9); k++) {
    const ax = x0 + 0.08 + 0.55 * hf(k * 3 + 1), az = z0 + (z1 - z0) * (0.15 + 0.7 * hf(k * 3 + 2));
    const ang = (hf(k * 3 + 3) - 0.5) * 1.6 + (hf(k + 40) < 0.5 ? 0 : Math.PI);
    folds.push({ ax, az, dx: Math.cos(ang), dz: Math.sin(ang), L: 0.2 + 0.35 * hf(k + 20), A: 0.009 + 0.013 * hf(k + 30), w: 0.012 + 0.014 * hf(k + 50) });
  }
  const rumple = (x, z) => {
    let h = 0;
    for (const f of folds) {
      const px = x - f.ax, pz = z - f.az, al = px * f.dx + pz * f.dz, pe = -px * f.dz + pz * f.dx;
      if (al < -0.03 || al > f.L) continue;
      const taper = (1 - sm(0.3 * f.L, f.L, al)) * sm(-0.03, 0.02, al);
      h += f.A * taper * Math.exp(-(pe * pe) / (f.w * f.w * (1 + 1.5 * al / f.L)));
    }
    const lz = (z - (z0 + (z1 - z0) * 0.38)) / 0.16, lx = (x - (x0 + (x1 - x0) * 0.62)) / 0.5;
    return h + 0.018 * Math.exp(-lz * lz - lx * lx * lx * lx);
  };
  // cloth coordinates (x, z) -> position; past the mattress edges the cloth falls over the side / foot
  const surf = (x, z, lift) => {
    const ex = Math.max(0, x - x1), ez = Math.max(0, z0 - z, z - z1), e = Math.hypot(ex, ez);
    let y = lift + t * (1 - 0.45 * sm(0, 0.02, e)) - fall(e) + rumple(x, z) * (1 - sm(0, 0.03, e));
    y += 0.004 * noise.noise2(x * 7 + seed, z * 7) + 0.0035 * (1 - Math.abs(noise.noise2(x * 16 + seed * 2, z * 5.5))) ** 3;
    const px = ex > 0 ? x1 + out(ex) + 0.004 * noise.noise2(z * 9, seed) * sm(0, 0.03, ex) : x;
    const pz = z < z0 ? z0 - out(z0 - z) : z > z1 ? z1 + out(z - z1) : z;
    return [px, y, pz];
  };
  const cover = gridGeo(nu, nv, (u, v) => {
    const z = z0 - hang + v * D, a = xf(z), x = a + u * (x1 + hang - a);
    const p = surf(x, z, 0); return [p[0], p[1], p[2], x, z];
  });
  // the flap: the head of the quilt folded back over itself toward the foot, lining side up
  const lining = gridGeo(14, nv, (u, v) => {
    const z = z0 - hang + v * D, a = xf(z), x = a + u * flap(z);
    const p = surf(x, z, 0);
    const bump = 0.005 * Math.sin(Math.PI * Math.min(1, u * 1.6)) + 0.002 * noise.noise2(x * 21 + seed, z * 13);
    return [p[0], p[1] + t * 0.92 + bump - 0.006 * u - t * 0.55 * sm(0.86, 1, u) ** 1.5, p[2], x, z];   // r3b: the free edge rolls down, no paper-sharp lip
  });
  // soft roll along the fold line (the cloth's thickness turning over)
  const rollPts = []; for (let k = 0; k <= 24; k++) { const z = z0 - hang * 0.25 + k / 24 * (D - hang * 0.5); const p = surf(xf(z), z, 0); rollPts.push([p[0] - 0.002, p[1] + t * 0.45, p[2]]); }
  return { cover, lining, rollPts };
}
