// r3b lived-in traces: fallen leaves where the wind leaves them on and around the 台基 — piled against the 槛墙,
// drifted in at the open porch ends (the gable porch doors), in the lee of the eave columns, in the corners of the
// step treads against the 垂带, a couple blown in over the threshold. The garden is swept, so: few, in corners only.
// Leaves are small curled polygons (no texture): camphor / osmanthus ellipses and a few maple / 梧桐 lobed ones,
// in browns, ochres and dull yellows; the ones out in the rain are darker (wet). Hall-local coordinates.
import { rng } from '../../core/util.js';

const PAL = [
  [0.20, 0.10, 0.045], [0.28, 0.15, 0.05], [0.36, 0.22, 0.07], [0.40, 0.30, 0.10], [0.14, 0.09, 0.05],
  [0.30, 0.10, 0.045], [0.24, 0.17, 0.08], [0.09, 0.065, 0.04],
];

/** One leaf at (x, y, z), heading a (rad), length L. kind 0 = ellipse (camphor / osmanthus), 1 = lobed (maple). */
function leaf(B, Kb, x, y, z, a, L, kind, col, r) {
  const W = L * (kind ? 0.95 : 0.42 + 0.12 * r());
  const curl = (0.15 + 0.3 * r()) * W, arch = (r() - 0.35) * 0.12 * L;   // edges curl up, midrib arches (or sags)
  const flip = r() < 0.3;     // underside up: paler, duller
  const tw = (r() - 0.5) * 0.4;  // twist along the blade
  const c0 = flip ? [col[0] * 1.25 + 0.03, col[1] * 1.25 + 0.025, col[2] * 1.2 + 0.015] : col;
  const ca = Math.cos(a), sa = Math.sin(a);
  const NS = 6, NW = 2;
  const half = (t) => {
    if (kind) { // 5-lobed palmate outline (polar-ish around the petiole end, mapped onto the blade length)
      const lob = Math.abs(Math.sin(t * Math.PI * 2.5));
      return (W / 2) * Math.sin(Math.PI * Math.min(1, t * 1.05)) ** 0.7 * (0.55 + 0.45 * lob);
    }
    return (W / 2) * Math.sin(Math.PI * t) ** 0.85 * (1 - 0.18 * t);
  };
  const P = (t, s) => {   // t 0..1 along the blade, s -1..1 across
    const hw = half(t);
    const u = (t - 0.35) * L, v = s * hw;
    const lift = curl * s * s + arch * Math.sin(Math.PI * t) + tw * v * (t - 0.5) * 2 + 0.0015;
    return [x + u * ca - v * sa, y + Math.max(0.002, lift), z + u * sa + v * ca];
  };
  const pts = [];
  for (let i = 0; i <= NS; i++) { const row = []; for (let j = -NW; j <= NW; j++) row.push(P(i / NS, j / NW)); pts.push(row); }
  const nrm = (A, Bp, C) => {
    const ux = Bp[0] - A[0], uy = Bp[1] - A[1], uz = Bp[2] - A[2], vx = C[0] - A[0], vy = C[1] - A[1], vz = C[2] - A[2];
    let n = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    if (n[1] < 0) n = n.map((q) => -q);
    const l = Math.hypot(n[0], n[1], n[2]) || 1; return n.map((q) => q / l);
  };
  for (let i = 0; i < NS; i++) for (let j = 0; j < 2 * NW; j++) {
    const A = pts[i][j], Bq = pts[i][j + 1], C = pts[i + 1][j + 1], D = pts[i + 1][j];
    // vein darkening along the midrib, lighter margins
    const mid = Math.abs(j + 0.5 - NW) / NW;
    const k = (0.88 + 0.2 * mid) * (0.92 + 0.16 * r());
    const cc = [c0[0] * k, c0[1] * k, c0[2] * k];
    const uv = [[i / NS, j / (2 * NW)], [i / NS, (j + 1) / (2 * NW)], [(i + 1) / NS, (j + 1) / (2 * NW)]];
    B.face(Kb, [A, Bq, C], nrm(A, Bq, C), uv, cc);
    B.face(Kb, [A, C, D], nrm(A, C, D), [uv[0], uv[2], [(i + 1) / NS, j / (2 * NW)]], cc);
  }
  // petiole
  const pe = P(0, 0), pl = 0.15 * L;
  const q0 = [pe[0] - pl * ca, pe[1], pe[2] - pl * sa];
  const wq = 0.0012;
  B.face(Kb, [[pe[0] - wq * sa, pe[1], pe[2] + wq * ca], [pe[0] + wq * sa, pe[1], pe[2] - wq * ca], q0], [0, 1, 0], [[0, 0], [1, 0], [0, 1]], [c0[0] * 0.7, c0[1] * 0.7, c0[2] * 0.7]);
}

/**
 * Scatter the litter. spots: [x0, z0, x1, z1, y, n, alongWallAngle|null, wet]
 * Returns the leaf count.
 */
export function buildLitter(B, Kb, H) {
  const r = rng(7307);
  const fs = H.frontSteps, z1 = H.platform.maxZr;
  const sx = fs.xr[1] - 0.27;
  const spots = [
    // against the 槛墙 (porch side), both bays: drifts along the wall, mostly toward the gable ends
    [2.5, 2.96, 3.6, 3.05, 0, 4, 0], [4.2, 2.96, 5.6, 3.08, 0, 7, 0], [-3.6, 2.96, -2.5, 3.05, 0, 3, 0], [-5.6, 2.96, -4.0, 3.1, 0, 8, 0],
    // blown in through the gable porch doors: piles in the porch ends
    [5.25, 3.0, 5.65, 4.1, 0, 9, Math.PI / 2], [-5.65, 3.0, -5.2, 4.15, 0, 11, Math.PI / 2],
    // lee of the eave columns (north side) and the corner of the 下槛 at the 抱框
    [2.0, 3.86, 2.5, 3.95, 0, 3, null], [-2.5, 3.84, -2.0, 3.95, 0, 3, null], [5.45, 3.82, 5.62, 3.95, 0, 2, null], [-5.62, 3.82, -5.45, 3.95, 0, 3, null],
    [-2.04, 2.89, -1.85, 2.94, 0, 2, 0], [1.88, 2.89, 2.04, 2.95, 0, 1, 0],
    // a few loose ones on the porch and two blown in over the threshold
    [-4.5, 3.2, 4.5, 4.2, 0, 4, null], [-0.35, 2.35, 0.45, 2.62, 0, 2, null],
    // out on the 阶沿 (wet) and in the tread corners against the 垂带
    [-4.8, 4.45, -2.0, 5.1, 0, 3, null, 1], [2.8, 4.45, 5.2, 5.1, 0, 2, null, 1],
    [sx - 0.12, z1 + 0.03, sx - 0.01, z1 + 0.12, -0.15, 3, Math.PI / 2, 1], [-sx + 0.01, z1 + 0.03, -sx + 0.12, z1 + 0.12, -0.15, 2, Math.PI / 2, 1],
    [sx - 0.12, z1 + 0.32, sx - 0.01, z1 + 0.42, -0.30, 2, Math.PI / 2, 1], [-sx + 0.01, z1 + 0.32, -sx + 0.12, z1 + 0.44, -0.30, 3, Math.PI / 2, 1],
  ];
  // column bases (柱础 / 鼓磴, r ~0.22): leaves lie against them, never inside
  const COLS = [];
  for (const cx of H.colX) for (const cz of [H.rowZ.frontEave, H.rowZ.frontStep]) COLS.push([cx, cz]);
  const RB = 0.27;
  let n = 0;
  for (const [x0, za, x1, zb, y, cnt, along, wet] of spots) {
    for (let i = 0; i < cnt; i++) {
      let x = x0 + (x1 - x0) * r(), z = za + (zb - za) * r();
      for (const [cx, cz] of COLS) {
        const dx = x - cx, dz = z - cz, d = Math.hypot(dx, dz);
        if (d < RB) { const k = RB / Math.max(d, 1e-3); x = cx + dx * k; z = cz + dz * k; }
      }
      const a = along === null || along === undefined ? r() * Math.PI * 2 : along + (r() - 0.5) * 1.1 + (r() < 0.5 ? Math.PI : 0);
      const kind = r() < 0.18 ? 1 : 0;
      const L = kind ? 0.06 + 0.04 * r() : 0.045 + 0.05 * r();
      let col = PAL[Math.floor(r() * PAL.length)];
      if (wet) col = col.map((c) => c * 0.62);
      // stack: later leaves in a pile sit a hair higher
      leaf(B, Kb, x, y + 0.0008 * (i % 4), z, a, L, kind, col, r);
      n++;
    }
  }
  return n;
}
