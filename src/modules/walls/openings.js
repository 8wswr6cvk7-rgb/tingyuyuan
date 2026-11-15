// Openings in the walls: 月洞门 moon gate (砖细 ring, stone threshold, 砖额 plaques),
// 漏窗 lattice windows (砖细 frames + tile/plaster lattice), south garden door (granite frame,
// plank leaves with studs & rings) under a 砖细门罩 brick door hood with a small tiled roof.
import * as THREE from 'three';
import { Soup, sweep, framesInWall, chamferBox, cylinder, mat4, transformSoup } from './geo.js';
import { PATTERNS, clipPolylines, extendEnds } from './lattice.js';
import { buildTileSurface } from './roof.js';
import { rng } from '../../core/util.js';
import { TINT } from './materials.js';
export const atlasUV = (rect, u, v) => [rect[0] + (rect[2] - rect[0]) * u, rect[1] + (rect[3] - rect[1]) * v];

const T2 = 0.19;
const mirror = (prof) => prof.map(([u, v, sm]) => [-u, v, sm]).reverse();

/** wall-plane helpers for an opening location */
function wallFrame(o) {
  const L = o.loc;
  const O = [L.A[0], 0, L.A[1]];
  const d = L.d, n = L.n;
  const W = (s, y, off) => [L.A[0] + d[0] * s + n[0] * off, y, L.A[1] + d[1] * s + n[1] * off];
  // matrix: local x along wall (d), y up, z along n; origin at (s, y, 0)
  const M = (s, y, off = 0) => { const p = W(s, y, off); const m = new THREE.Matrix4().set(d[0], 0, n[0], p[0], 0, 1, 0, p[1], d[1], 0, n[1], p[2], 0, 0, 0, 1); return m; };
  return { O, d, n, W, M };
}

export async function buildOpenings(ctx, B, M, openings) {
  const { layout } = ctx;
  const out = { walkables: [], eaves: [] };
  // r5 (core 11.9): one main-thread task per opening (the nine were one ~0.55 s stretch)
  const Y = typeof ctx.yield === 'function' ? () => ctx.yield() : async () => {};
  for (const o of openings) {
    if (o.id === 'moonGate') moonGate(ctx, B, M, o, out);
    else if (o.id.startsWith('win')) latticeWindow(ctx, B, M, o);
    else if (o.id === 'door') gardenDoor(ctx, B, M, o, out);
    await Y();
  }
  void layout;
  return out;
}

// ------------------------------------------------------------------------------------ 月洞门
function moonGate(ctx, B, M, o, out) {
  const F = wallFrame(o);
  const R = o.R, cy = o.cy, sc = o.sc;
  const th0 = Math.asin((o.yT - cy) / R) - 0.07, th1 = Math.PI - th0;
  const arcPts = []; for (let k = 0; k <= 64; k++) { const t = th0 + (th1 - th0) * k / 64; arcPts.push([sc + R * Math.cos(t), cy + R * Math.sin(t)]); }
  const frames = framesInWall([o.loc.A[0], 0, o.loc.A[1]], o.loc.d, o.loc.n, arcPts, false, 1, false);
  sweep(B.soup('dressed'), frames, mouldProfile(0.175, T2 + 0.04, !ctx.params.has('wallsNoBead')), {});
  // keystone-like dressed blocks at the crown? (Suzhou moon gates are plain) — add subtle joint by texture only.
  // threshold stone (金山石 门槛石): r3 — low (6.5 cm proud of the ground), rounded worn arrises and a shallow
  // foot-worn hollow down the middle of the walking line; damp darkening comes from the granite's ground band
  {
    const Lx = 2.05, Dz = 2 * T2 + 0.2, Hs = 0.2, rr = 0.022;
    const hollow = (x, z) => 0.009 * Math.exp(-((x / 0.42) ** 2)) * (1 - 0.55 * (z / (Dz / 2)) ** 2) + 0.003 * Math.exp(-(((x - 0.25) / 0.2) ** 2));
    const NX = 22;
    const frs = [];
    for (let k = 0; k <= NX; k++) {
      const x = -Lx / 2 + Lx * k / NX;
      frs.push({ p: F.W(sc + x, o.yT, 0), a: [o.loc.n[0], 0, o.loc.n[1]], b: [0, 1, 0], s: x, t: [o.loc.d[0], 0, o.loc.d[1]] });
    }
    const profAt = (i) => {
      const x = -Lx / 2 + Lx * i / NX;
      const P = [[Dz / 2, -Hs]];
      for (let k = 0; k <= 3; k++) { const a = k / 3 * Math.PI / 2; P.push([Dz / 2 - rr + rr * Math.cos(a), -rr + rr * Math.sin(a) - (k === 3 ? hollow(x, Dz / 2 - rr) : 0), 1]); }
      for (let k = 1; k < 8; k++) { const z = Dz / 2 - rr - (Dz - 2 * rr) * k / 8; P.push([z, -hollow(x, z), 1]); }
      for (let k = 0; k <= 3; k++) { const a = Math.PI / 2 + k / 3 * Math.PI / 2; P.push([-Dz / 2 + rr + rr * Math.cos(a), -rr + rr * Math.sin(a) - (k === 0 ? hollow(x, -Dz / 2 + rr) : 0), 1]); }
      P.push([-Dz / 2, -Hs]);
      return P;
    };
    sweep(B.soup('granite'), frs, profAt, { closedProfile: true, capStart: true, capEnd: true });
    const walk = new THREE.Mesh(new THREE.BoxGeometry(Lx, Hs, Dz));
    walk.applyMatrix4(F.M(sc, o.yT - Hs / 2, 0)); out.walkables.push(walk);
  }
  // stepping stone on each side (worn bluestone slab)
  for (const side of [1, -1]) {
    const s = new Soup();
    chamferBox(s, 1.25, 0.2, 0.62, 0.02, F.M(sc + side * 0.04, o.g - 0.06, side * (T2 + 0.13 + 0.36)).multiply(mat4(0, 0, 0, side * 0.04)));
    B.soup('bluestone').append(s);
    const w = new THREE.Mesh(new THREE.BoxGeometry(1.25, 0.2, 0.62)); w.applyMatrix4(F.M(sc + side * 0.04, o.g - 0.06, side * (T2 + 0.13 + 0.36))); out.walkables.push(w);
  }
  // 砖额 plaques: main garden side (-n) 「别有洞天」, west court side (+n) 「通幽」
  const plaque = (side, rect, w, h) => {
    const yc = cy + R + 0.17 + 0.13 + h / 2;
    const off = side * (T2 + 0.004);
    // moulded frame (closed sweep around rectangle)
    const hw = w / 2, hh = h / 2;
    const rr = [[sc - hw, yc - hh], [sc + hw, yc - hh], [sc + hw, yc + hh], [sc - hw, yc + hh]];
    const fr = framesInWall([o.loc.A[0] + o.loc.n[0] * off, 0, o.loc.A[1] + o.loc.n[1] * off], o.loc.d, [o.loc.n[0] * side, o.loc.n[1] * side], rr, true, -1, true);
    const pf = [[0, 0], [0, 0.03], [-0.012, 0.03], [-0.03, 0.042, 1], [-0.05, 0.038, 1], [-0.068, 0.022], [-0.068, 0]];
    sweep(B.soup('dressed'), fr, pf.map(([u, v, s]) => [u, v, s]), {});
    // field panel with calligraphy
    const s = new Soup();
    const p = (u, v) => F.W(sc + u, yc + v, off + side * 0.02);
    const nrm = [o.loc.n[0] * side, 0, o.loc.n[1] * side];
    const uvx = (u) => (side > 0 ? 0.5 + u / w : 0.5 - u / w);
    s.quad({ p: p(-w / 2, -h / 2), n: nrm, uv: atlasUV(rect, uvx(-w / 2), 0) }, { p: p(w / 2, -h / 2), n: nrm, uv: atlasUV(rect, uvx(w / 2), 0) }, { p: p(w / 2, h / 2), n: nrm, uv: atlasUV(rect, uvx(w / 2), 1) }, { p: p(-w / 2, h / 2), n: nrm, uv: atlasUV(rect, uvx(-w / 2), 1) });
    B.soup('signs').append(s);
    // field back fill (edge strip so it is not paper-thin)
    const e = new Soup();
    chamferBox(e, w + 0.02, h + 0.02, 0.02, 0.004, F.M(sc, yc, off + side * 0.009));
    B.soup('dressed').append(e);
  };
  plaque(-1, M.signRects.moon, 1.18, 0.38);
  plaque(1, M.signRects.moon2, 0.72, 0.34);
}

// ------------------------------------------------------------------------------------ 漏窗
/** moulded 砖细 窗套 profile (u radial away from the opening, v along the wall normal), front half then mirrored:
 *  outer fillet, chamfer, flat, cavetto, sunk band, bead 圆线, quirk, chamfered arris into the reveal. */
function mouldProfile(Wd, F, innerBead = false) {
  const P = [[Wd, T2 - 0.002], [Wd, F - 0.01], [Wd - 0.007, F - 0.002], [Wd - 0.03, F - 0.002]];
  for (let k = 1; k <= 3; k++) { const a = k / 3 * Math.PI / 2; P.push([Wd - 0.03 - 0.016 * (1 - Math.cos(a)), F - 0.002 - 0.016 * Math.sin(a), 1]); }
  P.push([Wd - 0.068, F - 0.018]);
  for (let k = 0; k <= 4; k++) { const a = Math.PI - k / 4 * Math.PI; P.push([Wd - 0.079 + 0.0095 * Math.cos(a), F - 0.018 + 0.0095 * Math.sin(a), 1]); }
  P.push([Wd - 0.093, F - 0.018], [Wd - 0.093, F - 0.026]);
  if (innerBead) {
    // r5 (arch#16): 地穴 线脚 at the opening arris — a 5 mm quirk, a 2.1 cm bead standing 5 mm proud of the flat band,
    // then a 1.4 cm chamfer into the soffit (the ring read as a plain cast band)
    P.push([0.042, F - 0.026], [0.042, F - 0.031]);
    for (let k = 0; k <= 6; k++) { const a = k / 6 * Math.PI; P.push([0.0305 + 0.0105 * Math.cos(a), F - 0.031 + 0.0105 * Math.sin(a), k > 0 && k < 6 ? 1 : 0]); }
    P.push([0.02, F - 0.036], [0.006, F - 0.05], [0, F - 0.054]);
  } else P.push([0.006, F - 0.026], [0, F - 0.032]);
  const back = P.map(([u, v, sm]) => [u, -v, sm]).reverse();
  return [...P, ...back];
}

function latticeWindow(ctx, B, M, o) {
  const F = wallFrame(o);
  const outline = o.outline;
  // moulded brick surround (projects 3.6 cm from the plaster)
  const frames = framesInWall([o.loc.A[0], 0, o.loc.A[1]], o.loc.d, o.loc.n, outline, true, 1, true);
  sweep(B.soup('dressed'), frames, mouldProfile(0.125, T2 + 0.036), {});
  // lattice of lime-plastered 望砖 / tile strips set in the middle of the wall (r3: 3.2-3.8 cm faces, ~8.5 cm deep,
  // 3 mm arrises; hand-made wobble in line and width; tile-built patterns are tiles on edge, 2.6 cm x 12 cm)
  const local = outline.map(([s, y]) => [s - o.sc, y - o.cy]);
  const lines = clipPolylines(PATTERNS[o.pattern](), local);
  const tileBuilt = o.pattern === 'fishscale' || o.pattern === 'taoqian';
  const curvy = o.pattern === 'sunflower' || o.pattern === 'haitang';
  // r5 (detail#15 / arch#1): the curved 葵花 / 海棠 patterns are PAIRED roof-tile arcs (two 1.3 cm tiles back to back,
  // lime-plastered: 2.9 cm face, 7.5 cm deep) with the lime joint between the pair as a fine line down the face; flat
  // faces with 3 mm arrises; their own bucket / plaster clone with soft, unchipped EDGE (no stitched seams, no pillows)
  const w = tileBuilt ? 0.026 : curvy ? 0.029 : (o.pattern === 'wanzi' || o.pattern === 'icecrack' ? 0.034 : 0.036), d = tileBuilt ? 0.12 : curvy ? 0.075 : 0.085, c = 0.003;
  const key = tileBuilt ? 'tileV' : 'lattice';
  const tint = tileBuilt ? TINT.tileLattice : (o.pattern === 'icecrack' || o.pattern === 'wanzi' ? TINT.latticeGrey : TINT.latticeWhite);
  const prof = [[w / 2, -d / 2 + c], [w / 2, d / 2 - c], [w / 2 - c, d / 2], [-w / 2 + c, d / 2], [-w / 2, d / 2 - c], [-w / 2, -d / 2 + c], [-w / 2 + c, -d / 2], [w / 2 - c, -d / 2]];
  // paired-tile section: a 1 mm deep, 2.4 mm lime joint at the middle of the front and back faces
  const gj = 0.0012, gd = 0.001;
  const profPair = [[w / 2, -d / 2 + c], [w / 2, d / 2 - c], [w / 2 - c, d / 2], [gj, d / 2], [0, d / 2 - gd], [-gj, d / 2], [-w / 2 + c, d / 2], [-w / 2, d / 2 - c],
    [-w / 2, -d / 2 + c], [-w / 2 + c, -d / 2], [-gj, -d / 2], [0, -d / 2 + gd], [gj, -d / 2], [w / 2 - c, -d / 2]];
  const soup = B.soup(key, tint);
  const rr = rng(o.sc * 1000 + o.cy * 77 | 0);
  // junctions (polyline ends and shared vertices) collect dirt, hairline cracks and algae
  const junc = [];
  const addJ = (q) => { for (const j of junc) if (Math.abs(j[0] - q[0]) < 0.012 && Math.abs(j[1] - q[1]) < 0.012) { j[2]++; return; } junc.push([q[0], q[1], 1]); };
  const resample = (pl, closed, step) => {
    const outp = []; const n = pl.length, m = closed ? n : n - 1;
    for (let k = 0; k < m; k++) {
      const p = pl[k], q = pl[(k + 1) % n]; const L = Math.hypot(q[0] - p[0], q[1] - p[1]); const ns = Math.max(1, Math.ceil(L / step));
      for (let t = 0; t < ns; t++) outp.push([p[0] + (q[0] - p[0]) * t / ns, p[1] + (q[1] - p[1]) * t / ns]);
    }
    if (!closed) outp.push(pl[n - 1]);
    return outp;
  };
  lines.forEach((pl) => {
    const closed = pl.length > 3 && Math.hypot(pl[0][0] - pl[pl.length - 1][0], pl[0][1] - pl[pl.length - 1][1]) < 1e-5;
    const src0 = closed ? pl.slice(0, -1) : extendEnds(pl, 0.035, local);
    if (!closed) { addJ(pl[0]); addJ(pl[pl.length - 1]); }
    let src = resample(src0, closed, 0.022);
    // closed rings: start at a smooth vertex so that no cusp sits on the seam
    const turnAt = (arr, i) => { const n = arr.length, p = arr[(i - 1 + n) % n], q = arr[i], r2 = arr[(i + 1) % n];
      const ax = q[0] - p[0], ay = q[1] - p[1], bx = r2[0] - q[0], by = r2[1] - q[1]; const la = Math.hypot(ax, ay) || 1, lb = Math.hypot(bx, by) || 1;
      return (ax * bx + ay * by) / (la * lb); };
    if (closed) { let i0 = 0; while (i0 < src.length && turnAt(src, i0) < 0.9) i0++; if (i0 < src.length) src = [...src.slice(i0), ...src.slice(0, i0)]; }
    const ext = src.map(([u, v]) => [o.sc + u, o.cy + v]);
    const vo = (rr() - 0.5) * 0.0012;
    const fr0 = framesInWall([o.loc.A[0] + o.loc.n[0] * vo, 0, o.loc.A[1] + o.loc.n[1] * vo], o.loc.d, o.loc.n, ext, closed, 1, true);
    // sharp cusps (turn > ~65 deg): round join — a fan of unscaled frames at the corner instead of a long mitre spike
    const fr = [];
    for (let i = 0; i < fr0.length; i++) {
      const n = ext.length, ii = i % n;
      const interior = closed ? true : (ii > 0 && ii < n - 1);
      const last = closed && i === fr0.length - 1;
      if (!interior || last) { fr.push(fr0[i]); continue; }
      const p = ext[(ii - 1 + n) % n], q = ext[ii], r2 = ext[(ii + 1) % n];
      let t0 = [q[0] - p[0], q[1] - p[1]], t1 = [r2[0] - q[0], r2[1] - q[1]];
      const l0 = Math.hypot(...t0) || 1, l1 = Math.hypot(...t1) || 1; t0 = [t0[0] / l0, t0[1] / l0]; t1 = [t1[0] / l1, t1[1] / l1];
      const cs = t0[0] * t1[0] + t0[1] * t1[1];
      if (cs > 0.42) { fr.push(fr0[i]); continue; }
      const a0 = Math.atan2(t0[1], t0[0]); let dA = Math.atan2(t1[1], t1[0]) - a0;
      while (dA > Math.PI) dA -= 2 * Math.PI; while (dA < -Math.PI) dA += 2 * Math.PI;
      const M2 = Math.max(2, Math.ceil(Math.abs(dA) / 0.22));
      for (let m = 0; m <= M2; m++) {
        const ang = a0 + dA * m / M2, tx = Math.cos(ang), ty = Math.sin(ang);
        const nx = ty, ny = -tx;                                         // outward = right of travel (as framesInWall)
        fr.push({ ...fr0[i], a: [o.loc.d[0] * nx, ny, o.loc.d[1] * nx], t: [o.loc.d[0] * tx, ty, o.loc.d[1] * tx], s: fr0[i].s + m * 1e-4 });
      }
    }
    // hand-made irregularity: lateral wobble ±0.8 mm, width ±6 %, depth ±3 % (periodic on closed rings)
    const S = fr[fr.length - 1].s || 1;
    const ph = [rr() * 6.28, rr() * 6.28, rr() * 6.28];
    const fq = (f) => (closed ? Math.max(1, Math.round(S * f / 6.2832)) * 6.2832 / S : f);
    const f1 = fq(31), f2 = fq(83), f3 = fq(19), f4 = fq(47);
    for (const f of fr) {
      const al = Math.hypot(f.a[0], f.a[1], f.a[2]) || 1;
      const wob = 0.0006 * Math.sin(f.s * f1 + ph[0]) + 0.0003 * Math.sin(f.s * f2 + ph[1]);
      const ws = 1 + 0.06 * Math.sin(f.s * f3 + ph[2]) + 0.025 * Math.sin(f.s * f2 * 1.7 + ph[0]);
      const ds = 1 + 0.03 * Math.sin(f.s * f4 + ph[1]);
      f.p = [f.p[0] + f.a[0] / al * wob, f.p[1] + f.a[1] / al * wob, f.p[2] + f.a[2] / al * wob];
      f.a = f.a.map((x) => x * ws); f.b = f.b.map((x) => x * ds);
    }
    const i0 = soup.count;
    sweep(soup, fr, curvy && closed ? profPair : prof, { closedProfile: true, capStart: !closed, capEnd: !closed });
    // per-strip value jitter (hand-made, re-limed at different times)
    const jit = 0.93 + 0.12 * rr();
    for (let i = i0; i < soup.count; i++) { soup.c[i * 3] *= jit; soup.c[i * 3 + 1] *= jit; }
  });
  // inner border strip hugging the reveal: the pattern ends die into it instead of stopping as loose stubs
  if (!tileBuilt) {
    const ring = resample(outline.map(([s, y]) => [s, y]), true, 0.022);
    const frB = framesInWall([o.loc.A[0], 0, o.loc.A[1]], o.loc.d, o.loc.n, ring, true, 1, true);
    const wb = w * 1.15, profB = prof.map(([u, v]) => [u * wb / w - wb / 2 + 0.002, v * 1.04]);
    const i0 = soup.count;
    sweep(soup, frB, profB, { closedProfile: true });
    for (let i = i0; i < soup.count; i++) { soup.c[i * 3] *= 0.96; soup.c[i * 3 + 1] *= 0.96; }
  }
  // shared interior vertices of different polylines are junctions as well
  {
    const seen = new Map();
    lines.forEach((pl, li) => { for (const q of pl) { const k = Math.round(q[0] * 200) + ',' + Math.round(q[1] * 200); const e = seen.get(k); if (e === undefined) seen.set(k, li); else if (e !== li) addJ(q); } });
  }
  // material story in the vertex colours (plaster: r,g tint, b = streak 0..1, b > 1 = green algae amount):
  // recesses darker toward the wall mid-plane, dirt on up-facing ledges, grime + algae creeping up from the
  // lower bars, dirt and hairline cracking at the junctions, occlusion next to the surround
  const cx = o.loc.A[0] + o.loc.d[0] * o.sc, cz = o.loc.A[1] + o.loc.d[1] * o.sc;
  const R0 = Math.max(...local.map(([u, v]) => Math.hypot(u, v)));
  const hn = (x, y) => { const a = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453; return a - Math.floor(a); };
  const vn = (x, y) => { const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy; const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
    return (hn(ix, iy) * (1 - ux) + hn(ix + 1, iy) * ux) * (1 - uy) + (hn(ix, iy + 1) * (1 - ux) + hn(ix + 1, iy + 1) * ux) * uy; };
  for (let i = 0; i < soup.count; i++) {
    const px = soup.p[i * 3], py = soup.p[i * 3 + 1], pz = soup.p[i * 3 + 2];
    const nx = soup.n[i * 3], ny = soup.n[i * 3 + 1], nz = soup.n[i * 3 + 2];
    const along = (px - cx) * o.loc.d[0] + (pz - cz) * o.loc.d[1], up = py - o.cy;
    const dz = Math.abs((px - cx) * o.loc.n[0] + (pz - cz) * o.loc.n[1]);
    const face = Math.abs(nx * o.loc.n[0] + nz * o.loc.n[1]);                 // 1 on the front / back faces
    const depth = Math.min(1, dz / (d / 2));
    const ru = Math.hypot(along, up) / R0;
    const low = Math.min(1, Math.max(0, (0.15 - up / R0) / 1.05));            // 0 above centre .. 1 at the bottom
    let jd = 1, js = 0; for (const j of junc) { const dx = along - j[0], dy = up - j[1]; const dd = Math.hypot(dx, dy); if (dd < jd) jd = dd;
      if (dy < 0 && dy > -0.16 && Math.abs(dx) < 0.014) js = Math.max(js, (1 - Math.abs(dx) / 0.014) * (1 + dy / 0.16)); }   // run-off streak below
    const nJ = 1 - Math.min(1, jd / 0.04);
    const n1 = vn(along * 9 + 3.1, up * 9), n2 = vn(along * 31, up * 31 + 7.7);
    let k = face > 0.7 ? 1 : 0.4 + 0.45 * depth;
    // r5: the reveal faces of the strips are shaded grey, not stained olive (the streak tint read yellow-green there)
    let st = face > 0.7 ? 0.3 + 0.5 * low * n1 : 0.12 + 0.2 * (1 - depth);
    let alg = 0;
    if (ny > 0.55) { k *= 0.5 + 0.14 * n2; st = Math.max(st, 0.9); alg = 0.4 + 0.5 * low; }          // dirty ledges
    else if (ny < -0.55) k *= 0.84;
    // r5 (arch#1): dirt wedges in the inner corners where strips meet; patchy lime wash (+-8 %, 8-15 cm patches)
    k *= 1 - 0.4 * nJ * nJ; st = Math.max(st, 0.75 * nJ);
    k *= 0.92 + 0.16 * vn(along * 7.3 + 11.0, up * 7.3 - 4.0);
    if (face > 0.7) { k *= (1 - 0.38 * low * (0.3 + 0.7 * n1)) * (1 - 0.3 * js) * (0.9 + 0.14 * n2); st = Math.max(st, 0.8 * js); }
    k *= 1 - 0.2 * Math.max(0, (ru - 0.72) / 0.28);
    k *= 1 - 0.1 * low;
    alg = Math.max(alg, low * low * smoothstep01((n1 - 0.35) / 0.4) * 0.9);
    if (key !== 'tileV') {
      soup.c[i * 3] *= k; soup.c[i * 3 + 1] *= k;
      soup.c[i * 3 + 2] = alg > 0.05 ? 1 + Math.min(1, alg) : Math.min(1, st);
    } else {
      soup.c[i * 3] *= k; soup.c[i * 3 + 1] *= k;
      soup.c[i * 3 + 2] = Math.min(1, 0.15 + 0.6 * low + 0.4 * (ny > 0.55 ? 1 : 0));   // tile: moss affinity
    }
  }
}
const smoothstep01 = (x) => { const t = Math.max(0, Math.min(1, x)); return t * t * (3 - 2 * t); };

// ------------------------------------------------------------------------------------ door
function gardenDoor(ctx, B, M, o, out) {
  const F = wallFrame(o);
  const D = ctx.layout.WALLS.southDoor;
  const g = o.g, sc = o.sc, hw = D.width / 2, H = D.height;
  const r = rng(77);
  const depth = 2 * T2 + 0.03;
  const gs = (w, h, dd, s, y, off, c = 0.012) => { const q = new Soup(); chamferBox(q, w, h, dd, c, F.M(s, y, off)); B.soup('granite').append(q); };
  // jambs, lintel, threshold, floor stones
  gs(0.17, H + 0.02, depth, sc - hw - 0.085, g + H / 2 + 0.01, 0);
  gs(0.17, H + 0.02, depth, sc + hw + 0.085, g + H / 2 + 0.01, 0);
  gs(2 * hw + 0.34 + 0.06, 0.21, depth + 0.02, sc, g + H + 0.105, 0, 0.015);
  gs(2 * hw, 0.17, depth - 0.02, sc, g + 0.085 - 0.03, 0);
  gs(2 * hw + 0.6, 0.18, 0.7, sc, g - 0.08, T2 + 0.34, 0.02);       // garden-side 踏步 slab
  gs(2 * hw + 0.4, 0.18, 0.55, sc, g - 0.09, -(T2 + 0.27), 0.02);   // outer step
  // 门枕石 door pillow stones (garden side, carrying the pivots)
  for (const sd of [-1, 1]) gs(0.16, 0.26, 0.34, sc + sd * (hw - 0.07), g + 0.13, T2 + 0.14, 0.02);
  const walk = new THREE.Mesh(new THREE.BoxGeometry(2 * hw + 0.6, 0.18, 0.7)); walk.applyMatrix4(F.M(sc, g - 0.08, T2 + 0.34)); out.walkables.push(walk);
  // leaves (closed), set just behind the garden face
  const leafH = H - 0.14, leafT = 0.055, leafOff = T2 - 0.07;
  const doorS = B.soup('woodExt', TINT.door);
  for (const sd of [-1, 1]) {
    const x0 = sc + sd * 0.002, x1 = sc + sd * hw;
    const planks = 4, pw = (hw - 0.002) / planks;
    for (let k = 0; k < planks; k++) {
      const cx = x0 + sd * (pw * (k + 0.5));
      const q = new Soup();
      chamferBox(q, pw - 0.004, leafH, leafT + (r() - 0.5) * 0.004, 0.006, F.M(cx, g + 0.14 + leafH / 2, leafOff), { grain: 'y' });
      doorS.append(q);
    }
    // battens on the outer (street) side
    for (const yy of [0.35, 1.2, 2.0]) { const q = new Soup(); chamferBox(q, hw - 0.04, 0.11, 0.035, 0.008, F.M((x0 + x1) / 2, g + 0.14 + yy, leafOff - leafT / 2 - 0.018)); doorS.append(q); }
    // iron straps + studs + 铺首 ring (garden face)
    const fz = leafOff + leafT / 2;
    for (const yy of [0.42, 1.92]) {
      const q = new Soup(); chamferBox(q, hw - 0.03, 0.055, 0.006, 0.002, F.M((x0 + x1) / 2, g + 0.14 + yy, fz + 0.003)); B.soup('woodExt', TINT.iron).append(q);
      for (let k = 0; k < 4; k++) studAt(B, F, x0 + sd * (0.09 + k * 0.17), g + 0.14 + yy, fz + 0.006, 0.013);
    }
    for (let row = 0; row < 4; row++) for (let k = 0; k < 3; k++) studAt(B, F, x0 + sd * (0.12 + k * 0.2), g + 0.14 + 0.72 + row * 0.27, fz, 0.02);
    // 铺首: round plate + ring
    const px = sc + sd * 0.11, py = g + 1.1;
    const plate = new Soup(true); plate.col = TINT.iron; cylinder(plate, 0, 0, 0, 0.012, [0.075, 0.068], 18, { capTop: true });   // r3b: iron tint (was white -> read as a pale wooden disc)
    transformSoup(plate, F.M(px, py, fz).multiply(new THREE.Matrix4().makeRotationX(Math.PI / 2)));
    B.soup('woodExt', TINT.iron).append(plate);
    const ring = new THREE.TorusGeometry(0.062, 0.008, 6, 20);
    ring.applyMatrix4(F.M(px, py - 0.07, fz + 0.022).multiply(new THREE.Matrix4().makeRotationX(-0.18)));
    B.geo('woodExt', ring, TINT.iron);
    const knob = new Soup(true); knob.col = TINT.iron; cylinder(knob, 0, 0, 0, 0.03, [0.018, 0.012], 8, { capTop: true }); transformSoup(knob, F.M(px, py, fz).multiply(new THREE.Matrix4().makeRotationX(Math.PI / 2))); B.soup('woodExt', TINT.iron).append(knob);
  }
  hood(ctx, B, M, o, F, out);
}

function studAt(B, F, s, y, off, r) {
  const g = new THREE.SphereGeometry(r, 7, 3, 0, Math.PI * 2, 0, Math.PI / 2);
  g.applyMatrix4(F.M(s, y, off).multiply(new THREE.Matrix4().makeRotationX(Math.PI / 2)));
  B.geo('woodExt', g, TINT.iron);
}

// ------------------------------------------------------------------------------------ 门罩
function hood(ctx, B, M, o, F, out) {
  const g = o.g, sc = o.sc, H = ctx.layout.WALLS.southDoor.height;
  const face = T2;               // garden face offset (+n side)
  const y0 = g + H + 0.21;       // lintel top
  const dB = (w, h, d, y, off, c = 0.01) => { const q = new Soup(); chamferBox(q, w, h, d, c, F.M(sc, y, off)); B.soup('dressed').append(q); return q; };
  const Wd = 2.36;
  // 下枋 lower beam with mouldings
  dB(Wd, 0.13, 0.07, y0 + 0.08, face + 0.035);
  dB(Wd + 0.06, 0.03, 0.09, y0 + 0.16, face + 0.045, 0.008);
  // panel zone (字碑 centre, 兜肚 sides) on a back plate
  const zy0 = y0 + 0.175, zy1 = zy0 + 0.42;
  dB(Wd - 0.12, zy1 - zy0, 0.04, (zy0 + zy1) / 2, face + 0.02);
  const nrm = [o.loc.n[0], 0, o.loc.n[1]];
  const ps = B.soup('signs'); const HR = M.signRects.hood;
  const panel = (u0, u1, v0, v1, ua, ub) => {
    const p = (u, v) => F.W(sc + u, v, face + 0.046);
    ps.quad({ p: p(u0, v0), n: nrm, uv: atlasUV(HR, ua, 0) }, { p: p(u1, v0), n: nrm, uv: atlasUV(HR, ub, 0) }, { p: p(u1, v1), n: nrm, uv: atlasUV(HR, ub, 1) }, { p: p(u0, v1), n: nrm, uv: atlasUV(HR, ua, 1) });
  };
  // seen from the +n side, screen-right = +s
  panel(-0.46, 0.46, zy0 + 0.035, zy1 - 0.035, 0.0, 0.5);
  panel(0.5, 1.1, zy0 + 0.035, zy1 - 0.035, 0.5, 1.0);
  panel(-1.1, -0.5, zy0 + 0.035, zy1 - 0.035, 1.0, 0.5);
  // panel dividers (small posts)
  for (const u of [-1.13, -0.48, 0.48, 1.13]) { const q = new Soup(); chamferBox(q, 0.05, zy1 - zy0, 0.07, 0.008, F.M(sc + u, (zy0 + zy1) / 2, face + 0.035)); B.soup('dressed').append(q); }
  // 上枋 upper beam + cornice steps
  dB(Wd + 0.04, 0.12, 0.08, zy1 + 0.06, face + 0.04);
  dB(Wd + 0.14, 0.035, 0.13, zy1 + 0.137, face + 0.065, 0.008);
  // dentil brackets row (砖细 斗拱 imitation)
  for (let k = -9; k <= 9; k++) { const q = new Soup(); chamferBox(q, 0.055, 0.07, 0.15, 0.008, F.M(sc + k * 0.128, zy1 + 0.19, face + 0.075)); B.soup('dressed').append(q); }
  dB(Wd + 0.3, 0.04, 0.22, zy1 + 0.245, face + 0.11, 0.008);
  // hanging posts 垂柱 at the ends with bud knobs
  for (const sd of [-1, 1]) {
    const q = new Soup(); chamferBox(q, 0.085, 0.62, 0.085, 0.012, F.M(sc + sd * 1.24, zy1 - 0.12, face + 0.06)); B.soup('dressed').append(q);
    const k = new THREE.SphereGeometry(0.05, 10, 7); k.scale(1, 1.25, 1); k.applyMatrix4(F.M(sc + sd * 1.24, zy1 - 0.47, face + 0.06)); B.geo('dressed', k);
  }
  // small tiled roof: from the wall up at yR, down to the eave at projection P
  const yE = zy1 + 0.29, P = 0.5, yR = yE + 0.36, halfW = 1.5;
  const n = o.loc.n, d = o.loc.d;
  const S = (u, t) => { // u along wall (screen), t 0 at ridge -> P at eave (horizontal distance)
    const k = t / P; const y = yR + (yE - yR) * (0.82 * k + 0.18 * k * k);
    const lift = 0.06 * Math.pow(Math.abs(u) / halfW, 4) * k;
    return F.W(sc + u, y + lift, face + 0.005 + t);
  };
  const res = buildTileSurface(B, S, -halfW, halfW, () => P, { pitch: 0.2, nt: 5, keyPan: 'tile', keyCover: 'tile', keyUnder: 'dressed', eaveDrop: 0.05 });
  // ridge against the wall and verge ends
  const ridgeP = []; for (let k = 0; k <= 8; k++) { const u = -halfW - 0.04 + (2 * halfW + 0.08) * k / 8; ridgeP.push(F.W(sc + u, yR + 0.03, face + 0.06)); }
  ridgeSweep(B, ridgeP, 0.07, 0.1);
  for (const sd of [-1, 1]) {
    const vp = []; for (let k = 0; k <= 6; k++) { const t = P * k / 6; const p = S(sd * (halfW + 0.02), t); vp.push([p[0], p[1] + 0.035, p[2]]); }
    ridgeSweep(B, vp, 0.045, 0.06);
  }
  // eave drip line
  const ep = []; for (let k = 0; k <= 10; k++) { const u = -halfW + 2 * halfW * k / 10; const p = S(u, P + 0.03); ep.push([p[0], p[1] - 0.06, p[2]]); }
  out.eaves.push(ep);
  void res; void d; void n;
}

/** simple rounded ridge along a 3D polyline. opts.perp: profile perpendicular to the path (for steep
 *  curls); opts.taper: end scale (the last frames shrink towards it). */
export function ridgeSweep(B, pts, halfW, h, key = 'plaster', opts = {}) {
  const fr = [];
  let s = 0;
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const p = pts[i], q = pts[Math.min(n - 1, i + 1)], pp = pts[Math.max(0, i - 1)];
    if (i > 0) s += Math.hypot(p[0] - pp[0], p[1] - pp[1], p[2] - pp[2]);
    let tx = q[0] - pp[0], ty = q[1] - pp[1], tz = q[2] - pp[2];
    const hl = Math.hypot(tx, tz) || 1, tl = Math.hypot(tx, ty, tz) || 1;
    const a = [-tz / hl, 0, tx / hl];
    let b = [0, 1, 0];
    if (opts.perp) { const t = [tx / tl, ty / tl, tz / tl]; b = [a[1] * t[2] - a[2] * t[1], a[2] * t[0] - a[0] * t[2], a[0] * t[1] - a[1] * t[0]]; if (b[1] < 0) b = b.map((v) => -v); }
    let k = 1;
    if (opts.taper) { const u = i / (n - 1); k = 1 - (1 - opts.taper) * Math.max(0, (u - 0.55) / 0.45) ** 1.5; }
    fr.push({ p, a: a.map((v) => v * k), b: b.map((v) => v * k), s, t: [tx / tl, ty / tl, tz / tl] });
  }
  const prof = [[halfW, -h * 0.6], [halfW, h * 0.15], [halfW * 0.7, h * 0.55, 1], [0, h * 0.7, 1], [-halfW * 0.7, h * 0.55, 1], [-halfW, h * 0.15], [-halfW, -h * 0.6]];
  sweep(B.soup(key, TINT.ridge), fr, prof, { closedProfile: true, capStart: true, capEnd: true });   // r3: closed (seen from below at gables)
}
