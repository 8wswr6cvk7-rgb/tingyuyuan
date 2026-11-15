// r6: 鼓磴 (腰鼓 drum base) spec shared by hall_frame (frame.js lathes the drums) and hall_joinery (joinery.js scribes the
// 抱框 / 下槛 / 须弥墩 to them). Pure functions, hall-local metres (x east, z south, y above the finished floor).
// One source of truth for the profile AND the 侧脚 lean of every column foot: r5 kept a copy of the profile in the
// joinery and ignored the (random) lean, so its fit could be off by up to 1.5 cm at the porch drums.

/** Catmull-Rom subdivision of a 2D polyline (k extra points per span), ends kept. */
export function catmull(P, k = 3) {
  const out = [];
  for (let i = 0; i < P.length - 1; i++) {
    const p0 = P[Math.max(0, i - 1)], p1 = P[i], p2 = P[i + 1], p3 = P[Math.min(P.length - 1, i + 2)];
    for (let j = 0; j <= k; j++) {
      const t = j / (k + 1), t2 = t * t, t3 = t2 * t;
      const f = (a, b, c, d) => 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      out.push([f(p0[0], p1[0], p2[0], p3[0]), f(p0[1], p1[1], p2[1], p3[1])]);
    }
  }
  out.push(P[P.length - 1]);
  return out;
}

/** drum height for a column of diameter d */
export const drumBase = (d) => (d > 0.28 ? 0.18 : 0.165);

/** 腰鼓 control profile [[radius, y], ...] bottom -> top (belly R = 1.42 r0 at 4.5 cm, seat 1.1 r0 at the top) */
export function drumProfile(d, base = drumBase(d)) {
  const r0 = d / 2, R = r0 * 1.42;
  return [[R * 0.93, 0.003], [R * 0.985, 0.016], [R, 0.045], [R * 0.995, 0.085], [R * 0.965, 0.12], [R * 0.9, base - 0.03], [r0 * 1.16, base - 0.012], [r0 * 1.1, base]];
}

const hash = (x, z, k) => { const s = Math.sin(x * 12.9898 + z * 78.233 + k * 37.719) * 43758.5453; return s - Math.floor(s); };
/**
 * 侧脚: the column foot is set out a few mm from the head (deterministic per column, same ranges as r3b):
 * 'porch' eave columns lean in ~1 cm (feet toward the courtyard, +z) with a few mm of x wander; the step (partition)
 * columns only in their free direction z, a little ('frontStep' +z, 'rearStep' -z); the rest stand plumb.
 */
export function columnLean(role, x, z) {
  if (role === 'porch') return [(hash(x, z, 1) - 0.5) * 0.008, 0.009 + 0.006 * hash(x, z, 2)];
  if (role === 'frontStep') return [0, 0.003 + 0.004 * hash(x, z, 3)];
  if (role === 'rearStep') return [0, -0.003 - 0.004 * hash(x, z, 4)];
  return [0, 0];
}

/**
 * Every drum of the hall (the same columns hall_frame builds): { x, z (axis at the foot, incl. lean), d, r0, R, base, st }
 * st = the lathed profile samples (catmull(ctl, 3)) [[r, y], ...] bottom -> top.
 */
export function hallDrums(H) {
  const cd = H.colDiameter || { eave: 0.26, step: 0.3, gable: 0.26 };
  const out = [];
  const add = (x, z, d, role) => {
    const base = drumBase(d), lean = columnLean(role, x, z);
    out.push({ x: x + lean[0], z: z + lean[1], d, r0: d / 2, R: d / 2 * 1.42, base, st: catmull(drumProfile(d, base), 3) });
  };
  const rows = H.rowZ;
  for (const x of [H.colX[1], H.colX[2]]) {
    add(x, rows.frontEave, cd.eave, 'porch');
    add(x, rows.frontStep, cd.step, 'frontStep');
    add(x, rows.rearStep, cd.step, 'rearStep');
    add(x, rows.rearEave, cd.eave, 'plumb');
  }
  for (const x of [H.colX[0], H.colX[3]]) for (const z of H.gableColZ) add(x, z, cd.gable, 'plumb');
  return out;
}
