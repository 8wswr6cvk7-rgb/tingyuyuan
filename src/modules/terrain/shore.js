// terrain/shore.js — r5 (detail#13): 驳岸 of stacked 黄石 along the visible natural shores (north shore walk, the
// west bay by the 曲桥). Irregular runs of angular split blocks set at the waterline — a submerged footing course with
// a flatter coping stone above, some stones stepped back up the bank — broken by gaps where the old silt bank and its
// pebble beach show through. Flat fracture facets (tilted planes, small chipped arrises, split sides), ochre greyed by
// weather and lichen; the stone shader adds the algae band / tide line at the water and moss in the joints, the water
// module's contact field hugs them (mesh tagged terrainFeature in terrain.js).
import { addStone } from './geom.js';
import { clamp } from '../../core/util.js';

// stretches of the layout pond outline that get a revetment ([x0, x1] or a predicate on the outline point)
const STRETCHES = [
  // north shore below the slab walk, east of the court revetment, west of the cliff / inlet rockery
  { id: 'north', keep: (x, z) => z < -2.3 && x > 0.1 && x < 10.2 },
  // west bay, between the 水榭 and the 曲桥's south abutment
  { id: 'westBay', keep: (x, z) => z > 7.4 && x > -16.8 && x < -11.95 },
  // the NW bay in front of the 水榭's north side (seen from the 曲桥 and the bank walk)
  { id: 'nwBay', keep: (x, z) => z > 0.35 && z < 1.7 && x > -15.7 && x < -11.6 },
  // south shore east of the 曲桥 (seen across the water from the hall terrace)
  { id: 'south', keep: (x, z) => z > 8.9 && x > -9.7 && x < -3.4 },
];

/** angular 黄石 block outline: an irregular split block (8-11 corners on a squarish base, straight facets between,
 *  one or two corners knocked off), never a regular polygon or a pillow */
function blockOutline(cx, cz, len, dep, rot, r) {
  const n = 8 + Math.floor(r() * 4), pts = [];
  const c = Math.cos(rot), s = Math.sin(rot);
  const ph = r() * 6.28, a2 = 0.08 + 0.1 * r();
  for (let i = 0; i < n; i++) {
    const t = (i + 0.55 * (r() - 0.5)) / n * Math.PI * 2;
    const ct = Math.cos(t), st = Math.sin(t);
    const k = Math.pow(Math.pow(Math.abs(ct), 5) + Math.pow(Math.abs(st), 5), -0.2);
    const rr = (0.8 + 0.24 * r()) * (1 + a2 * Math.sin(2 * t + ph));
    pts.push([ct * k * rr * len / 2, st * k * rr * dep / 2]);
  }
  // knock off one or two corners (fresh fracture facets)
  const out0 = [];
  for (let i = 0; i < n; i++) {
    const p = pts[i];
    if (r() < 0.22) { const a = pts[(i - 1 + n) % n], b = pts[(i + 1) % n]; const f = 0.25 + 0.2 * r();
      out0.push([p[0] + (a[0] - p[0]) * f, p[1] + (a[1] - p[1]) * f], [p[0] + (b[0] - p[0]) * f, p[1] + (b[1] - p[1]) * f]); }
    else out0.push(p);
  }
  const out = [];
  const m0 = out0.length;
  for (let i = 0; i < m0; i++) {
    const a = out0[i], b = out0[(i + 1) % m0], L = Math.hypot(b[0] - a[0], b[1] - a[1]), m = Math.max(1, Math.round(L / 0.08));
    for (let k = 0; k < m; k++) { const x = a[0] + (b[0] - a[0]) * k / m, z = a[1] + (b[1] - a[1]) * k / m; out.push([cx + x * c - z * s, cz + x * s + z * c]); }
  }
  return out;
}
// 黄石: ochre quartz sandstone greyed by weather and lichen (no orange leather)
const tintYellowStone = (r) => {
  const k = 0.55 + 0.3 * r(), g = 0.55 + 0.35 * r();
  return [0.92, 0.86, 0.78].map((v, i) => (v * (1 - g) + [0.78, 0.8, 0.82][i] * g) * k);
};

export function buildShoreRevetment(L, gh, mb, rand) {
  const r = rand('shore-revetment');
  const WY = L.WATER_Y, P = L.POND;
  const sd = (x, z) => L.shoreDistance(x, z);
  const inland = (x, z) => {             // unit normal pointing inland (gradient of the shore distance)
    const e = 0.15, gx = sd(x + e, z) - sd(x - e, z), gz = sd(x, z + e) - sd(x, z - e), l = Math.hypot(gx, gz) || 1;
    return [gx / l, gz / l];
  };
  let stones = 0;
  // keep clear of the bridge abutments / piers and the 水榭
  const bridges = Object.values(L.BRIDGES).map((b) => ({ path: b.path, w: b.width / 2 + 0.7 }));
  const clearOf = (x, z) => {
    for (const b of bridges) for (let i = 0; i < b.path.length - 1; i++) {
      const [ax, az] = b.path[i], [bx, bz] = b.path[i + 1], dx = bx - ax, dz = bz - az;
      const t = clamp(((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1), 0, 1);
      if (Math.hypot(x - ax - dx * t, z - az - dz * t) < b.w) return false;
    }
    const W = L.WATER_PAVILION;
    if (x > W.minX - 0.6 && x < W.maxX + 0.6 && z > W.minZ - 0.6 && z < W.maxZ + 0.6) return false;
    return true;
  };
  for (const S of STRETCHES) {
    // densified outline points of this stretch, in order
    const pts = [];
    for (let i = 0; i < P.length; i++) {
      const a = P[i], b = P[(i + 1) % P.length];
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]), m = Math.max(1, Math.ceil(l / 0.05));
      for (let k = 0; k < m; k++) { const x = a[0] + (b[0] - a[0]) * k / m, z = a[1] + (b[1] - a[1]) * k / m; if (S.keep(x, z)) pts.push([x, z]); }
    }
    if (pts.length < 4) continue;
    const acc = [0];
    for (let i = 1; i < pts.length; i++) acc.push(acc[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    const total = acc[acc.length - 1];
    const at = (sv) => {
      let i = 1; while (i < acc.length - 1 && acc[i] < sv) i++;
      const t = clamp((sv - acc[i - 1]) / Math.max(1e-6, acc[i] - acc[i - 1]), 0, 1);
      return [pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * t, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t, pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]];
    };
    // runs of 3-8 blocks laid end to end at the waterline (a footing course, its water face 5-15 cm out in the
    // pond, the top at about bank level), a second course stepped back on top of about half of them (half-bond),
    // short gaps (0.25-0.8 m) where the silt bank and its pebble beach show
    let s = 0.15 + r() * 0.4;
    while (s < total - 0.4) {
      const nRun = 4 + Math.floor(r() * 6);
      for (let k = 0; k < nRun && s < total - 0.3; k++) {
        const len = 0.5 + 0.45 * r() + 0.25 * r() * r();
        const sm = Math.min(total - 0.1, s + len / 2);
        const [px, pz, tx, tz] = at(sm);
        const tl = Math.hypot(tx, tz) || 1, ux = tx / tl, uz = tz / tl;
        const [nx, nz] = inland(px, pz);
        const rot = Math.atan2(uz, ux) + (r() - 0.5) * 0.22;
        const dep = 0.45 + 0.35 * r();
        const out = 0.3 + 0.12 * r();     // the water face at the REAL waterline (the graded bank meets the water ~0.15-0.3 m out of the layout outline)
        const cx = px - nx * out + nx * dep / 2, cz = pz - nz * out + nz * dep / 2;
        if (!clearOf(cx, cz) || !clearOf(px + ux * len / 2, pz + uz * len / 2) || !clearOf(px - ux * len / 2, pz - uz * len / 2)) { s += len; continue; }
        const poly = blockOutline(cx, cz, len, dep, rot, r);
        const gB = gh(px + nx * 0.6, pz + nz * 0.6);                 // the bank behind
        const topY = clamp(gB - 0.02 + (r() - 0.6) * 0.14, WY + 0.16, WY + 0.48);
        const tilt = 0.03 + 0.08 * r(), ta = r() * 6.2832;
        addStone(mb, { poly, top: { y: topY, gx: Math.cos(ta) * tilt + nx * 0.04, gz: Math.sin(ta) * tilt + nz * 0.04 }, bottom: WY - 0.45 - 0.15 * r(),
          bevel: 0.006 + 0.012 * r(), segs: 2, round: 0.012, roundSegs: 1,
          chip: 0.55 + 0.4 * r(), chipSize: 0.02 + 0.03 * r(), chipRes: 0.04, sideJag: 0.035 + 0.045 * r(), sideRows: 4,
          topNoise: 0.004 + 0.006 * r(), topFreq: 1.4 + 1.2 * r(), topNoise2: 0.0025, topFreq2: 10, topRings: [0.88, 0.62, 0.3],
          color: tintYellowStone(r), edgeDark: 0.8, footDark: 0.5,
          uvRot: r() * 6.28, uvOff: [r() * 20, r() * 20], rand: (Math.floor(r() * 13) + 0.72 + 0.26 * r()) / 13.7 });
        stones++;
        // second course, stepped back 10-25 cm, offset along the shore (half-bond), up to 15-30 cm higher
        if (r() < 0.5) {
          const l2 = len * (0.75 + 0.4 * r()), d2 = 0.36 + 0.2 * r();
          const back = 0.1 + 0.15 * r(), off = (r() - 0.3) * len * 0.6;
          const c2x = px - nx * out + nx * (back + d2 / 2 + 0.06) + ux * off, c2z = pz - nz * out + nz * (back + d2 / 2 + 0.06) + uz * off;
          const g2 = gh(c2x + nx * 0.3, c2z + nz * 0.3);
          const top2 = Math.max(topY + 0.08 + 0.08 * r(), g2 + 0.03 + 0.06 * r());   // a flat slab course, not a stump
          const ta2 = r() * 6.2832, tl2 = 0.04 + 0.08 * r();
          addStone(mb, { poly: blockOutline(c2x, c2z, l2, d2, rot + (r() - 0.5) * 0.4, r), top: { y: top2, gx: Math.cos(ta2) * tl2, gz: Math.sin(ta2) * tl2 },
            bottom: topY - 0.06, bevel: 0.006 + 0.01 * r(), segs: 2, round: 0.012, roundSegs: 1,
            chip: 0.5 + 0.4 * r(), chipSize: 0.018 + 0.025 * r(), chipRes: 0.04, sideJag: 0.03 + 0.035 * r(), sideRows: 4,
            topNoise: 0.004 + 0.005 * r(), topFreq: 1.8 + 1.2 * r(), topRings: [0.84, 0.5, 0.2],
            color: tintYellowStone(r), edgeDark: 0.84, footDark: 0.6,
            uvRot: r() * 6.28, uvOff: [r() * 20, r() * 20], rand: (Math.floor(r() * 13) + 0.72 + 0.26 * r()) / 13.7 });
          stones++;
        }
        s += len + 0.01 + 0.035 * r();
      }
      s += r() < 0.35 ? 0.25 + 0.5 * r() : 0.02 + 0.05 * r();   // mostly continuous; some gaps show the silt bank + pebbles
    }
  }
  return { stones };
}
