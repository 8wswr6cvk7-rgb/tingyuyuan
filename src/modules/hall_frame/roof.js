// hall_frame — roof carpentry: 椽 per 界 (荷包椽), 出檐椽 + 飞椽, 里口木, 眠檐, 瓦口板, 望砖 (seen between the
// rafters), porch 弓形轩 (curved 轩椽 + 轩望砖 + closing boards). Tiles, ridge and coping are in tiles.js.
// Ageing is per vertex: smoke soot rising toward the ridge indoors, silver-grey weathered eave timber with drip
// stains at the rafter tips, water tide-marks on the eave 望砖; every rafter differs by millimetres.
import * as THREE from 'three';
import { member, loft, rafterSection, roundRect, grid, shade, uvShift, boxMM, strip, tessX, sagGeo } from './geom.js';
import { noise } from '../../core/util.js';

const V3 = THREE.Vector3;
const sm = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

export function buildRoof(ctx, S, B, r, frameInfo) {
  const res = {};
  // r3b: wider log-to-log tone spread (each rafter its own log, some smoke-blackened, some paler)
  const woodK = () => { const k = 0.74 + 0.32 * r(); const h = (r() - 0.5) * 0.08; return [k * (1 + h), k, k * (1 - h)]; };
  // interior soot: rises with height toward the ridge, browner; exterior: silver-grey weathering
  // r3: ~2x stronger, starts lower (the ridge 界 reads clearly smoke-browned against the eave 界)
  const sootK = (y) => { const s = sm(3.7, 5.9, y); return [1 - 0.55 * s, 1 - 0.6 * s, 1 - 0.67 * s]; };
  const weather = [1.1, 1.12, 1.2];
  // r3b: lacquer worn off the exposed eave timber: lighter, greyer (desaturated), w 0..1
  // r5: the blue excess is now read by hfmat WOOD_GREY as a silvering cue (mix toward silver-grey), so it is gentler
  const silver = (w) => [1 + 0.04 * w, 1 + 0.2 * w, 1 + 0.42 * w];
  // r3b: everything on the main roof layer follows the purlin sag (S.sag); the porch 轩 hangs from its own 轩桁 (nosag)
  const add = (g, interior, k, nosag) => { if (!nosag) g = sagGeo(tessX(g, 0.3), S); shade(g, typeof k === 'function' ? k : () => k || woodK()); uvShift(g, r() * 9, r() * 3); B.add(`raf|${interior ? 'int' : 'ext'}`, g); };

  // rafter x positions (symmetric, 0.23 m pitch, last ones at the plaster face)
  const N = Math.round((S.GW.inner - 0.08) * 2 / S.RAF_PITCH);
  const x0 = -(N * S.RAF_PITCH) / 2;
  const XS = []; for (let k = 0; k <= N; k++) XS.push(x0 + k * S.RAF_PITCH);
  res.rafterX = XS;
  // r3b de-perfection: rafters are hand-laid, hand-hewn pieces: each column of rafters drifts ±8 mm, every piece another
  // ±7 mm with ±4 mm skew between its ends (not quite parallel), widths 64-86 mm, depths 44-56 mm (bottoms stay on the
  // purlins, so the tops vary under the 望砖), roll ±2°, a 1-5 mm sag and ±5 mm sideways bow, and a few replaced pieces.
  const jit = XS.map(() => [(r() - 0.5) * 0.016, (r() - 0.5) * 0.004]);
  /** per-rafter section (array of 2D points, .d = depth): width/depth jitter and a roll */
  const secFor = () => {
    const w = S.RAF_W + (r() - 0.5) * 0.022, d = S.RAF_D + (r() - 0.5) * 0.012, roll = (r() - 0.5) * 0.07;
    const c = Math.cos(roll), s = Math.sin(roll);
    const pts = rafterSection(w, d, 8).map(([a, b]) => [a * c - b * s, a * s + b * c]);
    pts.d = d;
    return pts;
  };
  /** multi-station straight member A->B (normal hint n) with a slight bow, so vertex colours can vary along it */
  const rafterGeo = (A, Bp, sec, n, bow = 0.002, side = 0) => {
    const L = A.distanceTo(Bp), ns = Math.max(2, Math.ceil(L / 0.3));
    const d = new V3().subVectors(Bp, A).normalize();
    const ay = n.clone().sub(d.clone().multiplyScalar(n.dot(d))).normalize();
    const ax = new V3().crossVectors(ay, d).normalize();
    const st = [];
    for (let i = 0; i <= ns; i++) {
      const t = i / ns;
      const c = A.clone().lerp(Bp, t).addScaledVector(ay, -bow * Math.sin(Math.PI * t)).addScaledVector(ax, side * Math.sin(Math.PI * t));
      st.push({ c, ax, ay, pts: sec });
    }
    return loft(st);
  };

  // ---------------------------------------------------------------- rafters 椽
  const P = (sg, az, y) => new V3(0, y, sg * az);
  const eaveX = { 1: [], [-1]: [] };                      // x of every 出檐椽 at its tip (the 飞椽 sits on it)
  for (const sg of [1, -1]) {
    for (let j = 0; j < S.nJ; j++) {
      const s = S.slope[j], nrm = 1 / Math.hypot(1, s);
      const zA = j === 0 ? 0.0 : S.PZ[j] - 0.07;
      const zB = j === S.nJ - 1 ? S.EAVE_RAF_END : S.PZ[j + 1] + 0.07;
      const bot = (az) => S.PYt[j] - (az - S.PZ[j]) * s;
      const n = new V3(0, 1, sg * s).multiplyScalar(nrm);
      const off = (S.RAF_D / 2);
      const pieces = [];
      if (sg < 0 && j === S.nJ - 1) pieces.push([zA, 4.16, true], [4.16, zB, false]);
      else pieces.push([zA, zB, sg > 0 ? (j < S.nJ - 1) : true]);
      // one physical rafter per (slope, 界, column): the rear eave rafter passes through the wall as two pieces
      const RF = XS.map((_, k) => {
        const x0 = XS[k] + jit[k][0] * 1.4 + (r() - 0.5) * 0.02;
        const rep = r();
        return { x0, x1: x0 + (r() - 0.5) * 0.014, sec: secFor(), bow: 0.001 + 0.005 * r(), side: (r() - 0.5) * 0.012,
          tone: rep < 0.06 ? [1.25, 1.12, 0.98] : rep > 0.94 ? [0.74, 0.72, 0.71] : [1, 1, 1], tip: (r() - 0.5) * 0.022, wear: 0.6 + 0.6 * r() };
      });
      for (const [za, zb, interior] of pieces) {
        for (let k = 0; k < XS.length; k++) {
          const R = RF[k], dy = jit[k][1];
          const xAt = (z) => R.x0 + (R.x1 - R.x0) * (z - zA) / (zB - zA);
          const zbb = zb === S.EAVE_RAF_END ? zb + R.tip : zb;
          const offk = R.sec.d / 2;
          const A = P(sg, za, bot(za) + dy).addScaledVector(n, offk); A.x = xAt(za);
          const Bp = P(sg, zbb, bot(zbb) + dy).addScaledVector(n, offk); Bp.x = xAt(zbb);
          if (zb === S.EAVE_RAF_END) eaveX[sg][k] = Bp.x;
          const bw = R.bow * (zb - za) / (zB - zA), sd = R.side * (zb - za) / (zB - zA);
          let g = sg > 0 ? rafterGeo(A, Bp, R.sec, n, bw, sd) : rafterGeo(Bp, A, R.sec, n, bw, -sd);
          g = sagGeo(g, S);
          const k0 = woodK().map((v, q) => v * R.tone[q]), ph = r() * 9;
          if (interior) shade(g, (px, py) => { const sk = sootK(py); return [k0[0] * sk[0], k0[1] * sk[1], k0[2] * sk[2]]; });
          else shade(g, (px, py, pz) => {   // weathered: lacquer worn grey toward the tips, darker drip stains
            const az = Math.abs(pz), tip = sm(4.55, 4.95, az);
            const wk = Math.min(1, (0.45 * sm(4.2, 4.7, az) + 0.55 * tip) * R.wear * (0.75 + 0.5 * noise.noise2(px * 9 + ph, az * 3)));
            const sv = silver(wk);
            const drip = tip * (0.25 + 0.25 * noise.noise2(px * 37 + ph, az * 9));
            return [k0[0] * sv[0] * (1 - drip), k0[1] * sv[1] * (1 - drip), k0[2] * sv[2] * (1 - drip * 0.9)];
          });
          uvShift(g, r() * 9, r() * 3);
          B.add(`raf|${interior ? 'int' : 'ext'}`, g);
        }
      }
      // eave-zone stubs beyond the plaster face (over the 垛头)
      if (j === S.nJ - 1) for (const x of [-(S.GW.inner + 0.13), S.GW.inner + 0.13]) {
        const za = S.GW.duoZ1 - 0.12, zb = S.EAVE_RAF_END;
        const A = P(sg, za, bot(za)).addScaledVector(n, off); A.x = x;
        const Bp = P(sg, zb, bot(zb)).addScaledVector(n, off); Bp.x = x;
        add(sg > 0 ? rafterGeo(A, Bp, secFor(), n) : rafterGeo(Bp, A, secFor(), n), false, weather.map((v) => v * 0.9));
      }
    }
  }

  // ---------------------------------------------------------------- 飞椽, 里口木, 眠檐, 瓦口板
  const XF = [...XS, -(S.GW.inner + 0.13), S.GW.inner + 0.13];
  const F = S.FLY, fn = 1 / Math.hypot(1, F.slope);
  res.flyHeads = [];
  for (const sg of [1, -1]) {
    const n = new V3(0, 1, sg * F.slope).multiplyScalar(fn);
    for (let k = 0; k < XF.length; k++) {
      const x = eaveX[sg][k] ?? XF[k];                     // r3b: sits on its own 出檐椽
      const st = [], hj = (r() - 0.5) * 0.02, wj = 1 + (r() - 0.5) * 0.1, roll = (r() - 0.5) * 0.06;
      for (const [az0, dk] of [[F.tail, 0.18], [F.tail + 0.16, 0.55], [F.tail + 0.34, 0.95], [F.tail + 0.42, 1], [F.tail + 0.62, 1], [F.head - 0.004, 1], [F.head, 0.94]]) {
        const az = az0 >= F.head - 0.005 ? az0 + hj : az0;
        const d = F.d * dk;
        const c = new V3(x, S.flyBottom(az), sg * az).addScaledVector(n, d / 2);
        const pts = roundRect(F.w * wj * (az > F.head - 0.01 ? 0.97 : 1), d, Math.min(0.006, d * 0.3), 2).map(([a, b]) => [a + roll * b, b - roll * a]);
        st.push({ c, pts });
      }
      const dir = new V3(0, -F.slope, sg).normalize();
      const ay = n.clone(), ax = new V3().crossVectors(ay, dir).normalize();
      const stations = st.map((q) => ({ c: q.c, ax, ay, pts: q.pts }));
      const g = loft(sg > 0 ? stations : stations.reverse().map((q) => ({ ...q, ax: ax.clone().negate() })));
      const k0 = woodK(), ph = r() * 9, wr = 0.7 + 0.5 * r();
      shade(g, (px, py, pz) => {   // r3b: 飞椽 are the most exposed timber: lacquer half gone, grey heads, dark wet end grain
        const az = Math.abs(pz), tip = sm(4.95, 5.22, az);
        const wk = Math.min(1, (0.5 + 0.5 * tip) * wr * (0.8 + 0.4 * noise.noise2(px * 11 + ph, az * 4)));
        const sv = silver(wk), endg = sm(F.head - 0.02, F.head, az);
        const drip = tip * (0.3 + 0.3 * noise.noise2(px * 41 + ph, az * 11)) + 0.25 * endg;
        return [k0[0] * sv[0] * (1 - drip), k0[1] * sv[1] * (1 - drip), k0[2] * sv[2] * (1 - drip * 0.9)];
      });
      uvShift(g, r() * 9, r() * 3);
      B.add('raf|ext', sagGeo(g, S));
      res.flyHeads.push({ x, sg, az: F.head + hj });
    }
    // 里口木 (on the 出檐椽 tips, notched for the 飞椽)
    const zl = (S.LIKOU.z0 + S.LIKOU.z1) / 2;
    const yl0 = S.T(S.LIKOU.z1) - 0.004, yl1 = S.flyBottom(S.LIKOU.z0) + 0.006;
    add(member(new V3(-S.GW.inner - 0.2, (yl0 + yl1) / 2, sg * zl), new V3(S.GW.inner + 0.2, (yl0 + yl1) / 2, sg * zl), roundRect(S.LIKOU.z1 - S.LIKOU.z0, yl1 - yl0, 0.006, 2)), false, [1.0, 0.98, 0.98]);
    // 眠檐 board on the 飞椽 heads
    const zm = F.head - 0.045, ym = S.flyTop(zm) + 0.011;
    const nm = new V3(0, 1, sg * F.slope).normalize();
    const boardW = (base, ph0) => (px) => { const w = 0.55 + 0.35 * noise.noise2(px * 0.9 + ph0, 2.7) + 0.15 * noise.noise2(px * 5.3, ph0); const sv = silver(Math.max(0, Math.min(1, w))); return [base * sv[0], base * sv[1], base * sv[2]]; };
    add(member(new V3(-S.GW.outer - 0.02, ym, sg * zm), new V3(S.GW.outer + 0.02, ym, sg * zm), roundRect(0.095, 0.022, 0.004, 2), nm), false, boardW(0.92, sg * 3.1));
    // 瓦口板: closes the gap between the 眠檐 and the tile ends
    const zw = F.head - 0.03, yw0 = ym + 0.008, yw1 = S.G(zw) + 0.03;
    add(member(new V3(-S.GW.outer - 0.02, (yw0 + yw1) / 2, sg * zw), new V3(S.GW.outer + 0.02, (yw0 + yw1) / 2, sg * zw), roundRect(0.025, yw1 - yw0, 0.004, 2)), false, boardW(0.8, sg * 7.7));
    res['mian' + sg] = { z: zm, y: ym };
  }

  // ---------------------------------------------------------------- 望砖 (underside surfaces between rafters)
  const xsGrid = [-S.GW.inner, ...XS.filter((x) => Math.abs(x) < S.GW.inner - 0.01), S.GW.inner];
  // r3: smoke plumes on the 望砖 above the lamps [x, z(local, south+), radius, strength]: hall 宫灯, altar candles,
  // study desk lamp, bedroom lamp
  const PLUMES = [[0, 0.5, 1.1, 0.9], [0, -2.3, 0.8, 0.7], [4.0, -1.6, 0.9, 0.6], [-4.0, -1.2, 0.9, 0.55]];
  const wz = (sg, za, zb, xa, xb, interior, yfn, kind = 'int') => {
    const cols = xsGrid.filter((x) => x > xa + 0.005 && x < xb - 0.005);
    const xs = [xa, ...cols, xb];
    const nu = xs.length - 1, nv = Math.max(2, Math.ceil(Math.abs(zb - za) / 0.11));
    const ph = r() * 50;
    // old leak stains (tide rings) in a few bays
    const stains = [];
    if (interior) for (let q = 0; q < 3; q++) if (r() < 0.45) stains.push({ x: xa + (xb - xa) * r(), z: za + (zb - za) * r(), rx: 0.18 + 0.25 * r(), rz: 0.25 + 0.35 * r(), k: 0.5 + 0.5 * r() });
    const g = grid(nu, nv, (u, v, i) => {
      const x = xs[i], az = za + (zb - za) * v;
      const y = yfn(az);
      let c, l;
      if (interior) {
        // r5 (arch#5 / detail#9): a world-space smoke field over a grey-buff 望砖 (texture ~0.62 sRGB): about 0.50 sRGB
        // over the lowest 界 falling to ~0.30 at the 脊桁, browner with height; plumes over the hall 宫灯, the altar
        // candles and the study / bedroom lamps; cobweb-dark corners along frames and purlins; old leak tide rings.
        // aLoc = (smoke mottling, leak) drives pixel-scale cloudy soot and stain outlines in the hf shader (kind 8).
        const zw = sg * az;
        const s = sm(3.7, 5.75, y) * (0.85 + 0.3 * noise.noise2(x * 0.7 + ph, az * 1.3));
        let plume = 0;
        for (const [px, pz, pr, pk] of PLUMES) plume += pk * Math.exp(-(((x - px) / pr) ** 2) - (((zw - pz) / (pr * 1.25)) ** 2));
        plume = Math.min(1, plume * (0.7 + 0.6 * noise.noise2(x * 1.9 + 3.1, zw * 1.7 + ph)));
        const dFrame = Math.min(Math.abs(Math.abs(x) - 2.25), Math.abs(Math.abs(x) - S.GW.inner));
        const dPur = Math.min(Math.abs(az - za), Math.abs(az - zb));
        const cob = Math.min(1, 0.7 * Math.exp(-dFrame / 0.22) + 0.45 * Math.exp(-dPur / 0.14) + 0.6 * Math.exp(-dFrame / 0.22 - dPur / 0.14));
        const k = 0.64 + 0.06 * noise.noise2(x * 0.9, az * 1.7 + ph);
        let m = 0;
        for (const st of stains) {
          const d = Math.hypot((x - st.x) / st.rx, (az - st.z) / st.rz);
          m += st.k * (0.1 * Math.exp(-d * d * 1.5) + 0.16 * Math.exp(-(((d - 1) / 0.16) ** 2)));
        }
        const D = k * (1 - 0.7 * s) * (1 - 0.45 * plume) * (1 - 0.24 * cob * (0.6 + 0.4 * noise.noise2(x * 5.3, az * 6.1 + ph)));
        c = [D * (1 - 0.5 * m), D * (1 - 0.1 * s - 0.08 * plume) * (1 - 0.75 * m), D * (1 - 0.24 * s - 0.17 * plume) * (1 - 1.05 * m)];
        l = [Math.min(1, 0.25 + 0.55 * s + 0.6 * plume), Math.min(1, 2.5 * m)];
      } else {
        // eaves (r5): weathered grey-buff (~0.42 sRGB), not a bright board: tide marks and damp toward the tips, leak
        // stains in the last bay where the tiles above weep (pixel-scale outlines from aLoc.y in the shader)
        const e = sm(4.3, 5.1, az);
        const tide = e * (0.2 + 0.22 * noise.noise2(x * 1.7 + ph, az * 6.0));
        const k = 0.42 + 0.06 * noise.noise2(x * 1.3, az * 2.0 + ph);
        c = [k * 0.99 * (1 - tide), k * 0.97 * (1 - tide * 0.95), k * 0.93 * (1 - tide * 1.1)];
        l = [0.2, Math.min(1, 0.35 + 0.65 * e)];
      }
      return { p: new V3(x, y, sg * az), u: x - x0, v: az * 1.12, c, l };
    }, sg < 0);
    B.add(`wz|${kind}`, sagGeo(g, S));
  };
  for (const sg of [1, -1]) {
    for (let j = 0; j < S.nJ; j++) {
      const za = j === 0 ? 0 : S.PZ[j] - 0.03, zb = j === S.nJ - 1 ? S.LIKOU.z0 : S.PZ[j + 1] + 0.03;
      const yfn = (az) => S.PYt[j] - (az - S.PZ[j]) * S.slope[j] + S.RAF_D / S.cosJ[j] - 0.002;
      const X = S.GW.inner;
      if (sg < 0 && j === S.nJ - 1) { wz(sg, za, 4.16, -X, X, true, yfn, 'int'); wz(sg, 4.16, zb, -X, X, false, yfn, 'ext'); }
      else { const int = sg > 0 ? j < S.nJ - 1 : true; wz(sg, za, zb, -X, X, int, yfn, int ? 'int' : 'ext'); }
      if (j === S.nJ - 1) for (const s2 of [-1, 1]) {   // over the 垛头 corner
        const xa = s2 > 0 ? X : -S.GW.outer - 0.02, xb = s2 > 0 ? S.GW.outer + 0.02 : -X;
        wz(sg, S.GW.duoZ1 - 0.05, zb, xa, xb, false, yfn, 'ext');
      }
    }
    // on the 飞椽 (between 里口木 and 眠檐)
    wz(sg, S.LIKOU.z1 - 0.02, F.head - 0.07, -S.GW.outer - 0.02, S.GW.outer + 0.02, false, (az) => S.flyTop(az) - 0.002, 'ext');
  }

  // ---------------------------------------------------------------- porch 弓形轩
  {
    const X = frameInfo.xuan;
    const sec = roundRect(0.058, 0.042, 0.008, 2);
    const yb = (z) => X.yBase + X.rise * Math.max(0, 1 - ((z - X.zc) / X.half) ** 2);
    const zs = []; for (let i = 0; i <= 12; i++) zs.push(X.zA - 0.05 + (X.zB - X.zA + 0.1) * (i / 12));
    for (let k = 0; k < XS.length; k++) {
      const x = XS[k] + jit[k][0] * 0.5;
      const w = 1 + (r() - 0.5) * 0.08, dd = 1 + (r() - 0.5) * 0.08;
      const st = zs.map((z) => {
        const y0 = yb(z);
        const dz = 0.01, dy = (yb(z + dz) - yb(z - dz)) / (2 * dz);
        const t = new V3(0, dy, 1).normalize();
        const ay = new V3(0, 1, -dy).normalize();
        const ax = new V3().crossVectors(ay, t).normalize();
        return { c: new V3(x, y0 + 0.021 * ay.y, z + 0.021 * ay.z), ax, ay, pts: sec.map(([a, b]) => [a * w, b * dd]) };
      });
      add(loft(st), false, woodK().map((v) => v * 1.02), true);
    }
    // 轩望砖 (curved, whitewashed underside, faint water stains toward the eave)
    const xsX = [-S.GW.inner, ...XS.filter((x) => Math.abs(x) < S.GW.inner - 0.01), S.GW.inner];
    const ph = r() * 30;
    const g = grid(xsX.length - 1, 24, (u, v, i) => {
      const x = xsX[i], z = X.zA - 0.07 + (X.zB - X.zA + 0.14) * v;
      const st = sm(3.6, 4.0, z) * (0.12 + 0.14 * noise.noise2(x * 2.3 + ph, z * 7));
      // r5: aged lime-washed 轩望砖 ~0.50 sRGB (was 0.6: the brightest thing in every upward porch view), smoke over the
      // two porch drum lanterns (x +-1.55, z 3.86), a little grime toward the 轩桁 at both ends
      let plume = 0;
      for (const sx of [-1, 1]) plume += Math.exp(-(((x - sx * 1.55) / 0.55) ** 2) - (((z - 3.86) / 0.45) ** 2));
      plume = Math.min(1, plume * (0.75 + 0.5 * noise.noise2(x * 2.1 + ph, z * 3.1)));
      const ends = 1 - sm(0.0, 0.25, Math.min(z - (X.zA - 0.07), X.zB + 0.07 - z));
      const k = (0.63 + 0.05 * noise.noise2(x * 1.1, z * 3 + ph)) * (1 - 0.4 * plume) * (1 - 0.15 * ends);
      return { p: new V3(x, yb(z) + 0.042 - 0.001, z), u: x - x0, v: z * 1.25, c: [k * 0.99 * (1 - st), k * 0.98 * (1 - st - 0.04 * plume), k * 0.95 * (1 - st * 1.1 - 0.1 * plume)],
        l: [0.2 + 0.7 * plume, Math.min(1, 1.5 * st)] };
    }, false);
    B.add('wz|xuan', g);
    // closing boards above the 轩桁 up to the roof rafters (hide the cavity over the 轩)
    for (const zq of [X.zA - 0.03, X.zB + 0.03]) {
      const y0 = X.yBase - 0.01, y1 = S.B(zq) + 0.01;
      B.add('panel|ext', boxMM(-S.GW.inner, y0, zq - 0.012, S.GW.inner, y1, zq + 0.012, 0.004, 'x'));
    }
  }
  return res;
}

/** lime fillet closing the tile bed along the outer edge of the eave zone over the 垛头 */
export function eaveZoneFillets(S, B, xOuter) {
  const COV_HALF = 0.085;
  for (const sg of [1, -1]) for (const s2 of [-1, 1]) {
    const xs = s2 * (xOuter + COV_HALF - 0.006), A = [], Bv = [];
    for (let i = 0; i <= 10; i++) { const az = S.GW.hoodFoot + 0.02 + (S.TILE_END + 0.12 - S.GW.hoodFoot - 0.02) * (i / 10); A.push(new V3(xs, S.G(az) + 0.03, sg * az)); Bv.push(new V3(xs, S.G(az) - 0.025, sg * az)); }
    B.add('lime|ext', shade(strip(A, Bv, { flip: (s2 > 0) !== (sg > 0) }), () => 0.75));
  }
}
