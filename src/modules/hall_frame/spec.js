// hall_frame — derived dimensions of 听雨堂 (all hall-local: xr east, yr above floor, zr south).
// Everything is computed from layout.HALL so the frame, roof and walls stay consistent.
export function makeSpec(H) {
  const R = H.purlinDiameter / 2;                                         // 0.12
  const half = H.purlins.filter((p) => p.z >= 0).sort((a, b) => a.z - b.z); // ridge -> eave
  const PZ = half.map((p) => p.z);                                         // [0, 1.4, 2.8, 4.2]
  const PYc = half.map((p) => p.y);                                        // purlin centres
  const PYt = PYc.map((y) => y + R);                                       // purlin tops (rafter seat)
  const nJ = PZ.length - 1;                                                // 3 界 per slope
  const slope = []; for (let j = 0; j < nJ; j++) slope.push((PYt[j] - PYt[j + 1]) / (PZ[j + 1] - PZ[j]));

  const RAF_W = 0.075, RAF_D = 0.05, RAF_PITCH = 0.23;   // 荷包椽
  const WZ_T = 0.016;                                    // 望砖 thickness
  const BED = 0.032;                                     // lime bed under tiles
  const EAVE_RAF_END = 4.95;                             // 出檐椽 tip (|z|)
  const FLY = { tail: 4.38, head: 5.22, slope: 0.40, w: 0.062, d: 0.05 };  // 飞椽
  const LIKOU = { z0: 4.86, z1: 4.95 };                  // 里口木 on 出檐椽 tips
  const TILE_END = 5.20;                                 // last regular course; 滴水/花边 beyond
  const LANE = 0.24, COURSE = 0.065;

  // index of 界 containing |z|
  const jIdx = (az) => { for (let j = 0; j < nJ; j++) if (az <= PZ[j + 1]) return j; return nJ - 1; };
  const cosJ = slope.map((s) => 1 / Math.hypot(1, s));
  /** rafter BOTTOM line (purlin tops), |z| */
  function B(az) {
    az = Math.abs(az);
    const j = jIdx(az);
    return PYt[j] - (az - PZ[j]) * slope[j];
  }
  /** vertical thickness of rafter & 望砖 at |z| */
  const rafTv = (az) => RAF_D / cosJ[jIdx(Math.abs(az))];
  const wzTv = (az) => WZ_T / cosJ[jIdx(Math.abs(az))];
  /** rafter top (望砖 underside) */
  const T = (az) => B(az) + rafTv(az);
  // 飞椽 bottom line
  const flyY0 = T(FLY.tail) + wzTv(FLY.tail);
  const flyBottom = (az) => flyY0 - (az - FLY.tail) * FLY.slope;
  const flyTv = FLY.d / (1 / Math.hypot(1, FLY.slope));
  const flyTop = (az) => { // tapered tail
    const k = Math.min(1, Math.max(0, (az - FLY.tail) / 0.42));
    return flyBottom(az) + flyTv * (0.15 + 0.85 * k);
  };
  /** raw tile-bed line (pan underside) */
  function Graw(az) {
    az = Math.abs(az);
    let g = T(az) + wzTv(az) + BED;
    if (az >= FLY.tail) g = Math.max(g, flyTop(az) + WZ_T * 1.05 + BED * 0.7);
    return g;
  }
  // smooth it (moving average keeps a convex profile above the raw line)
  const GS = [], GN = 560, GMAX = 5.6;
  for (let i = 0; i <= GN; i++) GS.push(Graw((i / GN) * GMAX));
  const GSm = GS.map((_, i) => {
    let s = 0, w = 0; const win = 22;
    for (let k = -win; k <= win; k++) {
      let ii = i + k; if (ii < 0) ii = -ii; if (ii > GN) ii = GN;
      const wk = 1 - Math.abs(k) / (win + 1); s += GS[ii] * wk; w += wk;
    }
    return Math.max(s / w, GS[i]);
  });
  /** smooth pan-underside height at |z| */
  function G(az) {
    az = Math.min(Math.abs(az), GMAX);
    const f = (az / GMAX) * GN, i = Math.min(GN - 1, Math.floor(f)), t = f - i;
    return GSm[i] * (1 - t) + GSm[i + 1] * t;
  }
  const dG = (az) => (G(az + 0.01) - G(az - 0.01)) / 0.02;
  const COVER_H = 0.105;                         // cover-tile crown above pan bottom (real stacked tiles)
  const Gt = (az) => G(az) + COVER_H;            // roof top surface (cover crowns)

  // ---------------------------------------------------------------- walls
  const gableX = H.colX[3];                      // 5.85
  const GW = {
    xc: gableX,
    inner: gableX - 0.02,                        // 5.83 : frame exposed (columns ~40% proud)
    outer: gableX + H.gable.thickness / 2,       // 6.04
    hoodInner: gableX - H.gable.thickness / 2,   // 5.66 : full-thickness hood above the roof
    duoInner: gableX - H.gable.thickness / 2,    // 垛头 inner face
    duoZ0: 4.30, duoZ1: 4.75,                    // 垛头 extent |z|
    hoodFoot: 4.45,                              // hood rises from the roof at |z| = 4.45
  };
  const RW = { inner: -4.15, outer: H.rearWall.zr - H.rearWall.thickness / 2 + 0.0 }; // -4.15 / -4.36
  RW.outer = -4.36;
  // hood (观音兜) top curve: rounded-ridge roof + bell
  const ridgeTop = G(0) + 0.69;
  function hoodY(z) {
    const az = Math.abs(z), c = 0.85;
    const zz = (az * az) / Math.sqrt(az * az + c * c);          // rounds the ridge kink, -> az further out
    return Gt(zz) + 0.15 + 0.88 * Math.exp(-((az / 2.2) ** 2));
  }

  // r3b de-perfection: the roof SAGS. Every purlin log deflects between its frames (L/350..L/500, the ridge and the
  // front eave purlins most), the rafters, 望砖, eave boards and tiles above follow it, and the eave cantilever droops a
  // little more toward its tip. sag(x, z) = downward offset (m) in hall-local coords; 0 at the frames and the gables.
  const CX = H.colX;                                                     // [-5.85, -2.25, 2.25, 5.85]
  const BAY_A = [0.0085, 0.0125, 0.0068];                                // west / middle / east bay amplitude
  const ROW_F = { 1: [1.2, 0.85, 1.05, 0.8], [-1]: [1.2, 1.0, 0.9, 0.95] };   // per purlin |z| = PZ (ridge..eave), per slope
  function sag(x, z) {
    if (x <= CX[0] || x >= CX[3]) return 0;
    const b = x < CX[1] ? 0 : x < CX[2] ? 1 : 2;
    const t = (x - CX[b]) / (CX[b + 1] - CX[b]);
    const f = ROW_F[z < 0 ? -1 : 1], az = Math.abs(z);
    let k;
    if (az >= PZ[nJ]) k = f[nJ] * (1 + 0.35 * Math.min(1, (az - PZ[nJ]) / 1.0));   // eave cantilever droops at the tip
    else { const j = jIdx(az), u = (az - PZ[j]) / (PZ[j + 1] - PZ[j]); k = f[j] * (1 - u) + f[j + 1] * u; }
    return BAY_A[b] * k * Math.sin(Math.PI * t);
  }

  return {
    sag,
    H, R, PZ, PYc, PYt, slope, nJ, jIdx, cosJ, B, T, rafTv, wzTv, G, dG, Gt, Graw, COVER_H,
    RAF_W, RAF_D, RAF_PITCH, WZ_T, BED, EAVE_RAF_END, FLY, flyBottom, flyTop, flyTv, LIKOU, TILE_END, LANE, COURSE,
    GW, RW, hoodY, ridgeTop,
    colX: H.colX, rows: H.rowZ, ties: H.ties,
  };
}
