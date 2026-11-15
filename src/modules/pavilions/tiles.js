// 蝴蝶瓦 roof tiles as REAL geometry: every pan (底瓦), cover (盖瓦), eave drip (滴水), eave cover end (花边),
// rolled-crown tile (黄瓜环) and valley pan (斜沟) is an instance of a small shell template with thickness.
// One InstancedMesh per template and structure; all share ONE material (the library roof_tile clone with a
// per-instance UV offset, so each tile samples its own world-continuous patch of lichen / moss / soot).
//
// Template frame: X across the lane, Y up (roof normal), Z along the lane pointing DOWN-slope (toward the eave).
// A tile occupies z in [-L, 0]; z = 0 is its exposed lower end. Origin = bottom of the shell at the lower end.
import * as THREE from 'three';
import { MB, norm, cross, sub, add, mul, madd, dot } from './kit.js';

// ------------------------------------------------------------------ dimensions (Suzhou 蝴蝶瓦, ~20 cm, 压七露三)
export const TILE = {
  pitch: 0.24,            // lane pair pitch (pan centre to pan centre)
  course: 0.065,          // exposed length per course (matches roof_tile texture course)
  panW: 0.225, panS: 0.034, panL: 0.21, panT: 0.011,
  covW: 0.19, covS: 0.036, covL: 0.21, covT: 0.012,
  base: 0.062,            // pan bottom above the rafter-top surface (望砖 0.02 + lime bedding)
  coverLift: 0.022,       // cover bottom edges above the pan bottom (rest on pan rims + mortar)
  stack: 0.016,           // lower end raised above upper end (courses overlap: visible lip step)
};
// total relief: cover crown above rafter-top surface
export const TILE_TOP = TILE.base + TILE.coverLift + TILE.covS + TILE.covT + TILE.stack * 0.7;   // ≈ 0.17

function finish(mb) {
  const g = mb.geometry();
  g.deleteAttribute('color');
  return g;
}

/** concave pan shell. o.under: add the underside (eave course); o.sides: rim faces */
export function panGeo(o = {}) {
  const w = o.w ?? TILE.panW, s = o.s ?? TILE.panS, L = o.L ?? TILE.panL, t = o.t ?? TILE.panT;
  const nx = o.nx ?? 10, taper = o.taper ?? 0.06, nz = o.nz ?? 1;
  const mb = new MB();
  const W = (z) => w * (1 - taper * (-z / L));
  const y0 = (x, ww) => s * (2 * x / ww) ** 2;
  const dydx = (x, ww) => 8 * s * x / (ww * ww);
  const zs = []; for (let k = 0; k <= nz; k++) zs.push(-L + (L * k) / nz);
  const surf = (top) => {
    const rows = zs.map((z) => { const ww = W(z); const r = []; for (let i = 0; i <= nx; i++) { const x = (i / nx - 0.5) * ww; const n = norm([-dydx(x, ww), 1, 0]); r.push(mb.vert([x, y0(x, ww) + (top ? t : 0), z], top ? n : mul(n, -1), x, z)); } return r; });
    for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) mb.quad(rows[k][i], rows[k][i + 1], rows[k + 1][i + 1], rows[k + 1][i]);
  };
  surf(true);
  if (o.under) surf(false);
  // exposed lower lip (z = 0)
  { const ww = W(0); const a = [], b = []; for (let i = 0; i <= nx; i++) { const x = (i / nx - 0.5) * ww; a.push(mb.vert([x, y0(x, ww), 0], [0, 0, 1], x, -0.002)); b.push(mb.vert([x, y0(x, ww) + t, 0], [0, 0, 1], x, 0)); } for (let i = 0; i < nx; i++) mb.quad(a[i], a[i + 1], b[i + 1], b[i]); }
  if (o.sides) for (const sg of [-1, 1]) {
    const ids = [];
    for (const z of [-L, 0]) { const ww = W(z), x = sg * ww / 2; ids.push(mb.vert([x, y0(x, ww), z], [sg, 0.2, 0], z, 0), mb.vert([x, y0(x, ww) + t, z], [sg, 0.2, 0], z, t)); }
    mb.quad(ids[0], ids[2], ids[3], ids[1]);
  }
  return mb;
}

/** convex cover shell resting on its two edges (y = 0 at the edges) */
export function coverGeo(o = {}) {
  const w = o.w ?? TILE.covW, s = o.s ?? TILE.covS, L = o.L ?? TILE.covL, t = o.t ?? TILE.covT;
  const nx = o.nx ?? 12, taper = o.taper ?? 0.05;   // 12 segments: no faceted crests at 1-2 m
  const mb = new MB();
  const W = (z) => w * (1 - taper * (-z / L));
  const y0 = (x, ww) => s * (1 - (2 * x / ww) ** 2);
  const dydx = (x, ww) => -8 * s * x / (ww * ww);
  const surf = (top) => {
    const rows = [-L, 0].map((z) => { const ww = W(z); const r = []; for (let i = 0; i <= nx; i++) { const x = (i / nx - 0.5) * ww; const n = norm([-dydx(x, ww) * (top ? 1 : 1), 1, 0]); r.push(mb.vert([x, y0(x, ww) + (top ? t : 0), z], top ? n : mul(n, -1), x, z)); } return r; });
    for (let i = 0; i < nx; i++) mb.quad(rows[0][i], rows[0][i + 1], rows[1][i + 1], rows[1][i]);
  };
  surf(true);
  if (o.under) surf(false);
  { const ww = W(0); const a = [], b = []; for (let i = 0; i <= nx; i++) { const x = (i / nx - 0.5) * ww; a.push(mb.vert([x, y0(x, ww), 0], [0, 0, 1], x, -0.002)); b.push(mb.vert([x, y0(x, ww) + t, 0], [0, 0, 1], x, 0)); } for (let i = 0; i < nx; i++) mb.quad(a[i], a[i + 1], b[i + 1], b[i]); }
  for (const sg of [-1, 1]) {   // rim faces (the cover's thickness shows where it sits on the pans)
    const ids = [];
    for (const z of [-L, 0]) { const ww = W(z), x = sg * ww / 2; ids.push(mb.vert([x, 0, z], [sg, -0.3, 0], z, 0), mb.vert([x, t, z], [sg, 0.4, 0], z, t)); }
    mb.quad(ids[0], ids[2], ids[3], ids[1]);
  }
  return mb;
}

// extrude a 2D outline (in X-Y) from z = z0 to z0 + th, with forward lean (z grows with depth below y = yHinge)
function plateOutline(mb, top, bot, z0, th, lean, raised) {
  // top/bot: arrays of [x, y] sampled at the SAME x (left -> right); region between them
  const Z = (y) => z0 + Math.max(0, -y) * lean;
  const n = top.length;
  const fN = norm([0, lean, 1]);
  const F = [], Bk = [];
  for (let i = 0; i < n; i++) {
    F.push([mb.vert([top[i][0], top[i][1], Z(top[i][1]) + th], fN, top[i][0], top[i][1]), mb.vert([bot[i][0], bot[i][1], Z(bot[i][1]) + th], fN, bot[i][0], bot[i][1])]);
    Bk.push([mb.vert([top[i][0], top[i][1], Z(top[i][1])], [0, 0, -1], top[i][0], top[i][1]), mb.vert([bot[i][0], bot[i][1], Z(bot[i][1])], [0, 0, -1], bot[i][0], bot[i][1])]);
  }
  for (let i = 0; i < n - 1; i++) { mb.quad(F[i][0], F[i + 1][0], F[i + 1][1], F[i][1]); mb.quad(Bk[i][0], Bk[i][1], Bk[i + 1][1], Bk[i + 1][0]); }
  // bottom edge strip + ends
  for (let i = 0; i < n - 1; i++) {
    const a = bot[i], b = bot[i + 1];
    const en = norm([b[1] - a[1], -(b[0] - a[0]), 0]);
    const nn = en[1] > 0 ? mul(en, -1) : en;
    mb.quad(mb.vert([a[0], a[1], Z(a[1])], nn, a[0], 0), mb.vert([b[0], b[1], Z(b[1])], nn, b[0], 0), mb.vert([b[0], b[1], Z(b[1]) + th], nn, b[0], th), mb.vert([a[0], a[1], Z(a[1]) + th], nn, a[0], th));
  }
  for (const [i, sg] of [[0, -1], [n - 1, 1]]) {
    const a = top[i], b = bot[i];
    mb.quad(mb.vert([a[0], a[1], Z(a[1])], [sg, 0, 0], 0, a[1]), mb.vert([b[0], b[1], Z(b[1])], [sg, 0, 0], 0, b[1]), mb.vert([b[0], b[1], Z(b[1]) + th], [sg, 0, 0], th, b[1]), mb.vert([a[0], a[1], Z(a[1]) + th], [sg, 0, 0], th, a[1]));
  }
  if (raised) {  // raised inner field on the front face (moulded border reads as a frame)
    const { inset, h } = raised;
    const cx = 0, cy = (top[(n - 1) >> 1][1] + bot[(n - 1) >> 1][1]) / 2;
    const sc = (p) => [cx + (p[0] - cx) * (1 - inset), cy + (p[1] - cy) * (1 - inset)];
    const T = top.map(sc), Bo = bot.map(sc);
    const ring = T.concat(Bo.slice().reverse());
    const c = mb.vert([cx, cy, Z(cy) + th + h], fN, cx, cy);
    const ids = ring.map((p) => mb.vert([p[0], p[1], Z(p[1]) + th + h], fN, p[0], p[1]));
    for (let i = 0; i < ids.length; i++) mb.tri(c, ids[i], ids[(i + 1) % ids.length]);
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length];
      const en = norm([b[1] - a[1], -(b[0] - a[0]), 0]);
      const mid = [(a[0] + b[0]) / 2 - cx, (a[1] + b[1]) / 2 - cy];
      const nn = en[0] * mid[0] + en[1] * mid[1] < 0 ? mul(en, -1) : en;
      mb.quad(mb.vert([a[0], a[1], Z(a[1]) + th], nn, 0, 0), mb.vert([b[0], b[1], Z(b[1]) + th], nn, 0.01, 0), mb.vert([b[0], b[1], Z(b[1]) + th + h], nn, 0.01, h), mb.vert([a[0], a[1], Z(a[1]) + th + h], nn, 0, h));
    }
  }
}

/** 滴水: pan shell + pointed drip lip hanging at the lower end. Returns {mb, tip:[x,y,z]} */
export function dripGeo(o = {}) {
  const w = o.w ?? TILE.panW, s = o.s ?? TILE.panS;
  const mb = panGeo({ ...o, under: true, sides: true });
  const hTip = o.hTip ?? 0.078, hSide = o.hSide ?? 0.03, th = 0.013, lean = o.lean ?? 0.38;
  const n = 9, top = [], bot = [];
  for (let i = 0; i <= n; i++) {
    const x = (i / n - 0.5) * w, a = Math.abs(2 * x / w);
    top.push([x, s * a * a]);
    // pointed 如意 outline: shallow ogee sides meeting in a rounded point
    const y = -hTip + (hTip - hSide) * Math.pow(a, 1.25) + 0.008 * Math.sin(a * Math.PI) - 0.004 * Math.sin(a * Math.PI * 3);
    bot.push([x, y]);
  }
  plateOutline(mb, top, bot, 0, th, lean, { inset: 0.2, h: 0.003 });
  return { mb, tip: [0, -hTip, hTip * lean + th] };
}

/** 花边: cover shell + semicircular end plate (with a small raised medallion) */
export function flowerGeo(o = {}) {
  const w = o.w ?? TILE.covW, s = o.s ?? TILE.covS, t = o.t ?? TILE.covT;
  const mb = coverGeo({ ...o, under: true });
  const th = 0.014, lean = o.lean ?? 0.16, r = w / 2;
  const n = 11, top = [], bot = [];
  for (let i = 0; i <= n; i++) {
    const x = (i / n - 0.5) * w * 1.04, a = Math.min(1, Math.abs(2 * x / (w * 1.04)));
    top.push([x, s * (1 - a * a) + t + 0.004]);
    bot.push([x, -Math.sqrt(Math.max(0, 1 - a * a)) * r * 0.62]);
  }
  plateOutline(mb, top, bot, 0, th, lean, { inset: 0.24, h: 0.004 });
  // small round boss (flower) in the middle
  const cy = (s + t - r * 0.62) / 2 + 0.004, R0 = 0.017, zf = th + 0.004 + Math.max(0, -cy) * lean;
  const ids = [], c = mb.vert([0, cy, zf + 0.008], [0, 0, 1], 0, cy);
  for (let k = 0; k < 8; k++) { const ang = (k / 8) * Math.PI * 2; const p = [Math.cos(ang) * R0, cy + Math.sin(ang) * R0, zf]; ids.push(mb.vert(p, norm([Math.cos(ang), Math.sin(ang), 1.2]), p[0], p[1])); }
  for (let k = 0; k < 8; k++) mb.tri(c, ids[k], ids[(k + 1) % 8]);
  return mb;
}

/** 黄瓜环: tile bent over a rolled crown (radius Rc). Z spans [-L/2, L/2] across the crown. */
export function crownGeo(kind, Rc, o = {}) {
  const pan = kind === 'pan';
  const w = pan ? TILE.panW : TILE.covW, s = pan ? TILE.panS : TILE.covS, t = pan ? TILE.panT : TILE.covT;
  const L = o.L ?? 0.42, nx = pan ? 9 : 11, nz = 6;
  const mb = new MB();
  const yx = (x) => (pan ? s * (2 * x / w) ** 2 : s * (1 - (2 * x / w) ** 2));
  const dx = (x) => (pan ? 8 * s * x / (w * w) : -8 * s * x / (w * w));
  const bend = (z) => -(z * z) / (2 * Rc);
  for (const top of [true, false]) {
    const rows = [];
    for (let k = 0; k <= nz; k++) {
      const z = -L / 2 + (L * k) / nz, r = [];
      for (let i = 0; i <= nx; i++) {
        const x = (i / nx - 0.5) * w;
        let n = norm([-dx(x), 1, z / Rc]);
        if (!top) n = mul(n, -1);
        r.push(mb.vert([x, yx(x) + bend(z) + (top ? t : 0), z], n, x, z));
      }
      rows.push(r);
    }
    for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) mb.quad(rows[k][i], rows[k][i + 1], rows[k + 1][i + 1], rows[k + 1][i]);
  }
  return mb;
}

/** 苔 cushion: a low lumpy dome (origin at its base centre, Y up), ~9 x 6 cm, 2 cm high */
export function mossGeo() {
  const mb = new MB();
  const nA = 12, nR = 4, rx = 0.045, rz = 0.032, h = 0.02;
  const bump = (a) => 1 + 0.18 * Math.sin(a * 3 + 0.7) + 0.1 * Math.sin(a * 5 + 2.1);
  const c = mb.vert([0, h, 0], [0, 1, 0], 0.5, 0.5);
  const rings = [];
  for (let j = 1; j <= nR; j++) {
    const t = j / nR, ring = [];
    for (let i = 0; i < nA; i++) {
      const a = (i / nA) * Math.PI * 2, k = bump(a) * t;
      const y = h * Math.cos(t * Math.PI / 2) * (1 + 0.15 * Math.sin(a * 4 + j)) - 0.003 * t;
      const p = [Math.cos(a) * rx * k, y, Math.sin(a) * rz * k];
      const n = norm([Math.cos(a) * t * 1.4, 1.2 - t * 0.6, Math.sin(a) * t * 1.4]);
      ring.push(mb.vert(p, n, 0.5 + p[0] * 6, 0.5 + p[2] * 6));
    }
    rings.push(ring);
  }
  for (let i = 0; i < nA; i++) mb.tri(c, rings[0][(i + 1) % nA], rings[0][i]);
  for (let j = 0; j < nR - 1; j++) for (let i = 0; i < nA; i++) mb.quad(rings[j][i], rings[j][(i + 1) % nA], rings[j + 1][(i + 1) % nA], rings[j + 1][i]);
  return mb;
}
/** fallen leaf: a slightly cupped, curled blade ~6 x 3.5 cm lying on Y = 0 (both faces) */
export function leafGeo() {
  const mb = new MB();
  const nL = 6, nW = 2, L = 0.06, W = 0.035;
  for (const top of [true, false]) {
    const rows = [];
    for (let i = 0; i <= nL; i++) {
      const t = i / nL, half = W * 0.5 * Math.sin(Math.PI * Math.pow(t, 0.8)), r = [];
      for (let j = -nW; j <= nW; j++) {
        const x = (j / nW) * half, z = (t - 0.5) * L;
        const y = 0.004 + 0.006 * (x / (W * 0.5)) ** 2 + 0.005 * t * t + (top ? 0.0008 : 0);
        r.push(mb.vert([x, y, z], top ? [0, 1, 0] : [0, -1, 0], 0.5 + x * 8, t));
      }
      rows.push(r);
    }
    for (let i = 0; i < nL; i++) for (let j = 0; j < 2 * nW; j++) {
      if (top) mb.quad(rows[i][j], rows[i + 1][j], rows[i + 1][j + 1], rows[i][j + 1]);
      else mb.quad(rows[i][j], rows[i][j + 1], rows[i + 1][j + 1], rows[i + 1][j]);
    }
  }
  return mb;
}

// ------------------------------------------------------------------ instancing
export function buildTemplates() {
  const drip = dripGeo();
  return {
    geos: {
      pan: finish(panGeo()),
      cover: finish(coverGeo()),
      drip: finish(drip.mb),
      flower: finish(flowerGeo()),
      valley: finish(panGeo({ w: 0.34, s: 0.07, L: 0.32, t: 0.014, nx: 8, sides: true })),
      ridgeCover: finish(coverGeo({ w: 0.17, s: 0.06, L: 0.22, t: 0.013 })),
      moss: finish(mossGeo()),
      leaf: finish(leafGeo()),
    },
    dripTip: drip.tip,
    /** rolled-crown templates for a crown radius; returns the key suffix */
    crown(R) {
      const k = 'R' + Math.round(R * 100);
      if (!this.geos['crownPan' + k]) { this.geos['crownPan' + k] = finish(crownGeo('pan', R)); this.geos['crownCov' + k] = finish(crownGeo('cover', R)); }
      return k;
    },
  };
}

/** Collects tile instances: type -> matrices / colours / uv offsets */
export class TileSet {
  constructor(name) { this.name = name; this.g = new Map(); this.count = 0; }
  /** P: lower-end origin, X/Y/Z: orthonormal basis (right-handed, X = Y x Z), tone [r,g,b], uv [u,v] */
  add(type, P, X, Y, Z, tone, uv, sc = 1, clips = null) {
    let a = this.g.get(type);
    if (!a) this.g.set(type, (a = { m: [], c: [], u: [], k: [] }));
    a.k.push(clips && clips.length ? clips : null);
    a.m.push(X[0] * sc, X[1] * sc, X[2] * sc, 0, Y[0] * sc, Y[1] * sc, Y[2] * sc, 0, Z[0] * sc, Z[1] * sc, Z[2] * sc, 0, P[0], P[1], P[2], 1);
    a.c.push(tone[0], tone[1], tone[2]);
    a.u.push(uv[0], uv[1]);
    this.count++;
  }
  /** Bake all instances into ONE merged mesh (template shells transformed on the CPU): one draw call per
   *  structure, and the plain roof_tile + vertexColors program shared with the hall roof (no instancing variants). */
  flush(parent, material, T) {
    let nv = 0, ni = 0;
    for (const [type, a] of this.g) { const geo = T.geos[type], n = a.c.length / 3; nv += geo.attributes.position.count * n; ni += geo.index.count * n; }
    if (!nv) return [];
    const P = new Float32Array(nv * 3), N = new Float32Array(nv * 3), U = new Float32Array(nv * 2), C = new Float32Array(nv * 3), I = new Uint32Array(ni);
    let vo = 0, io = 0;
    for (const [type, a] of this.g) {
      const geo = T.geos[type];
      const gp = geo.attributes.position.array, gn = geo.attributes.normal.array, gu = geo.attributes.uv.array, gi = geo.index.array;
      const gvc = gp.length / 3, n = a.c.length / 3, m = a.m;
      for (let k = 0; k < n; k++) {
        const o = k * 16, base = vo;
        const cu = a.u[k * 2], cv = a.u[k * 2 + 1], cr = a.c[k * 3], cg = a.c[k * 3 + 1], cb = a.c[k * 3 + 2];
        const m0 = m[o], m1 = m[o + 1], m2 = m[o + 2], m4 = m[o + 4], m5 = m[o + 5], m6 = m[o + 6], m8 = m[o + 8], m9 = m[o + 9], m10 = m[o + 10];
        const tx = m[o + 12], ty = m[o + 13], tz = m[o + 14];
        const clips = a.k[k];
        for (let i = 0; i < gvc; i++) {
          const x = gp[i * 3], y = gp[i * 3 + 1], z = gp[i * 3 + 2];
          let wx = m0 * x + m4 * y + m8 * z + tx, wy = m1 * x + m5 * y + m9 * z + ty, wz = m2 * x + m6 * y + m10 * z + tz;
          if (clips) for (const c of clips) {
            // tile cut along a hip / valley / gable line: the part beyond the plane slides back onto it along the
            // tile axis (length or width) that crosses the plane most directly
            const d = (wx - c.p[0]) * c.n[0] + (wy - c.p[1]) * c.n[1] + (wz - c.p[2]) * c.n[2];
            if (d >= 0) continue;
            const zn = m8 * c.n[0] + m9 * c.n[1] + m10 * c.n[2], xn = m0 * c.n[0] + m1 * c.n[1] + m2 * c.n[2];
            // c.ax forces the slide axis ('x': along the tile width, e.g. 黄瓜环 crown rolls cut on a mitre; 'zpref':
            // along the lane unless the plane is nearly parallel to it — hip / valley cuts, so a tile that is mostly
            // past the line is shortened along its own length instead of folding sideways into a fin on the plane)
            if (c.ax === 'z' || (c.ax === 'zpref' && Math.abs(zn) > 0.3) || (c.ax !== 'x' && c.ax !== 'zpref' && Math.abs(zn) >= Math.abs(xn))) { const l = -d / zn; wx += m8 * l; wy += m9 * l; wz += m10 * l; }
            else { const l = -d / xn; wx += m0 * l; wy += m1 * l; wz += m2 * l; }
          }
          P[vo * 3] = wx; P[vo * 3 + 1] = wy; P[vo * 3 + 2] = wz;
          const nx = gn[i * 3], ny = gn[i * 3 + 1], nz = gn[i * 3 + 2];
          let qx = m0 * nx + m4 * ny + m8 * nz, qy = m1 * nx + m5 * ny + m9 * nz, qz = m2 * nx + m6 * ny + m10 * nz;
          const l = Math.hypot(qx, qy, qz) || 1; qx /= l; qy /= l; qz /= l;
          N[vo * 3] = qx; N[vo * 3 + 1] = qy; N[vo * 3 + 2] = qz;
          U[vo * 2] = gu[i * 2] + cu; U[vo * 2 + 1] = gu[i * 2 + 1] + cv;
          C[vo * 3] = cr; C[vo * 3 + 1] = cg; C[vo * 3 + 2] = cb;
          vo++;
        }
        for (let j = 0; j < gi.length; j++) I[io++] = base + gi[j];
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(P, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(N, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(U, 2));
    g.setAttribute('color', new THREE.BufferAttribute(C, 3));
    g.setIndex(new THREE.BufferAttribute(I, 1));
    g.computeBoundingSphere(); g.computeBoundingBox();
    const mesh = new THREE.Mesh(g, material);
    mesh.name = `tiles-${this.name}`;
    parent.add(mesh);
    this.g.clear();
    return [mesh];
  }
}

/**
 * Patch a library material so InstancedMesh geometry can carry a per-instance UV offset ('instUv').
 * Keeps the library's own onBeforeCompile / cache key.
 */
export function instUvPatch(m) {
  const obc = m.onBeforeCompile, key = m.customProgramCacheKey;
  m.onBeforeCompile = function (shader, r) {
    if (obc) obc.call(this, shader, r);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec2 instUv;')
      .replace(/void\s+main\s*\(\s*\)\s*\{/, 'void main() {\n  vec2 uvInst = uv + instUv;\n#define uv uvInst\n');
  };
  m.customProgramCacheKey = function () { return (key ? key.call(this) : '') + '|pavInstUv'; };
  m.needsUpdate = true;
  return m;
}

/** basis helper: from a surface normal Ny and a down-slope tangent Zs, build right-handed X,Y,Z; tilt lifts the lower end */
export function tileBasis(Ny, Zs, tilt = 0) {
  let Y = norm(sub(Ny, mul(Zs, dot(Ny, Zs))));
  let Z = norm(Zs);
  if (tilt) { Z = norm(madd(Z, Y, tilt)); }
  const X = norm(cross(Y, Z));
  Y = norm(cross(Z, X));
  return { X, Y, Z };
}

