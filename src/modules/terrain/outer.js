// terrain/outer.js — the neighbourhood outside the garden walls: 条石 lanes (transverse granite strips)
// along all four walls with a slightly sunken wall-foot drain, and a landing at the south garden door.
// Houses are built by the walls module beyond a 9 m band; our lanes live inside that band.
import { addStone } from './geom.js';

export const LANE = { inner: 28.24, innerZ: 22.24, width: 3.1, drain: 0.24 };

function tintLane(r) { const k = 0.42 + 0.2 * r() + 0.08 * r(); const w = (r() - 0.5) * 0.05; return [k * (1 + w), k * (1 + w * 0.3), k * (0.98 - w * 0.3)]; }

export function buildLanes(ctx, { rand, mb }) {
  const r = rand('lanes');
  const W = LANE.width, D = LANE.drain;
  // a lane is described in a local frame: along axis a (from a0 to a1), across axis c (from the wall outwards)
  const lanes = [
    { axis: 'x', fixed: LANE.innerZ, sign: 1, a0: -34.5, a1: 34.5 },     // south
    { axis: 'x', fixed: -LANE.innerZ, sign: -1, a0: -34.5, a1: 34.5 },   // north
    { axis: 'z', fixed: LANE.inner, sign: 1, a0: -LANE.innerZ, a1: LANE.innerZ },   // east
    { axis: 'z', fixed: -LANE.inner, sign: -1, a0: -LANE.innerZ, a1: LANE.innerZ }, // west
  ];
  const door = ctx.layout.WALLS.southDoor;
  const dx0 = door.center[0] - door.width / 2 - 0.45, dx1 = door.center[0] + door.width / 2 + 0.45, dz1 = LANE.innerZ + 0.64;
  const atDoor = (poly) => { const cx = poly.reduce((s, q) => s + q[0], 0) / poly.length, cz = poly.reduce((s, q) => s + q[1], 0) / poly.length; return cx > dx0 && cx < dx1 && cz > LANE.innerZ && cz < dz1; };
  for (const ln of lanes) {
    const P = (a, c) => (ln.axis === 'x' ? [a, ln.fixed + ln.sign * c] : [ln.fixed + ln.sign * c, a]);
    // wall-foot drain: long granite curbs set 1.5 cm lower than the lane
    let a = ln.a0;
    while (a < ln.a1 - 0.05) {
      const len = Math.min(0.9 + r() * 0.8, ln.a1 - a);
      const poly = [P(a + 0.004, 0.0), P(a + len - 0.004, 0.0), P(a + len - 0.004, D - 0.004), P(a + 0.004, D - 0.004)];
      if (atDoor(poly)) { a += len; continue; }
      addStone(mb.lane, { poly, top: { y: 0.018 + (r() - 0.5) * 0.006, gx: 0, gz: 0 }, depth: 0.14, bevel: 0.01, segs: 1, color: tintLane(r).map((v) => v * 0.85), uvRot: r() * 6, uvOff: [r() * 20, r() * 20], rand: r() });
      a += len;
    }
    // transverse strips: rows across the lane, two (sometimes three) stones per row
    a = ln.a0;
    while (a < ln.a1 - 0.08) {
      const rowW = Math.min(0.28 + r() * 0.16, ln.a1 - a);
      const cuts = [D];
      const n = r() < 0.18 ? 3 : 2;
      for (let k = 1; k < n; k++) cuts.push(D + (W - D) * (k / n) + (r() - 0.5) * 0.5);
      cuts.push(W + (r() - 0.5) * 0.12);
      for (let k = 0; k < cuts.length - 1; k++) {
        const c0 = cuts[k] + 0.005, c1 = cuts[k + 1] - 0.005;
        const j = () => (r() - 0.5) * 0.012;
        const poly = [P(a + 0.005 + j(), c0), P(a + rowW - 0.005 + j(), c0), P(a + rowW - 0.005 + j(), c1), P(a + 0.005 + j(), c1)];
        if (c0 < 0.7 && atDoor(poly)) continue;
        // worn hollow down the middle of the lane, stones slightly dished
        addStone(mb.lane, { poly, top: { y: 0.034 + (r() - 0.5) * 0.014, gx: (r() - 0.5) * 0.02, gz: (r() - 0.5) * 0.02 }, depth: 0.12, bevel: 0.008 + r() * 0.008, segs: 1,
          color: tintLane(r), uvRot: r() * 6, uvOff: [r() * 20, r() * 20], rand: r(), topNoise: 0.004, topFreq: 2.5 });
      }
      a += rowW;
    }
  }
  // landing before the south garden door
  {
    const x0 = door.center[0] - door.width / 2 - 0.45, x1 = door.center[0] + door.width / 2 + 0.45;
    const z0 = LANE.innerZ + 0.02, z1 = z0 + 0.62;
    addStone(mb.lane, { poly: [[x0, z0], [x1, z0], [x1, z1], [x0, z1]], top: { y: 0.06, gx: 0, gz: 0.01 }, depth: 0.2, bevel: 0.015, segs: 2, round: 0.006,
      color: tintLane(r).map((v) => v * 1.1), uvRot: 0, uvOff: [r() * 9, r() * 9], rand: r(), topNoise: 0.002 });
  }
}
