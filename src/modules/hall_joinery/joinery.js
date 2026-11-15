// 小木作 assembly: front façade (长窗 / 槛墙 + 半窗 / 横风窗), interior partitions (落地罩, 纱槅, 横披,
// 走马板, 板壁, 屏门), rear door & 和合窗, porch 挂落. Hall-local coordinates (x = xr, y above floor, z = zr).
import * as THREE from 'three';
import { Split, rotY, trans, mul } from './geo.js';
import { buildLeaf, buildSash } from './leaf.js';
import * as LAT from './lattice.js';
import { rng, noise } from '../../core/util.js';
import { hallDrums } from '../hall_frame/drum.js';   // r6: the 鼓磴 spec (profile + 侧脚 lean) shared with hall_frame

const D = Math.PI / 180;
const rotX = (a) => new THREE.Matrix4().makeRotationX(a);

/** leaf segment recipes (bottom -> top) */
const SEG = {
  // 长窗 h=2.894: lattice spans y 0.973..2.797 above the floor
  long: [{ k: 'rail', h: 0.055 }, { k: 'panel', h: 0.10, style: 'jia' }, { k: 'rail', h: 0.045 }, { k: 'panel', h: 0.46, style: 'qun' },
    { k: 'rail', h: 0.045 }, { k: 'panel', h: 0.12, style: 'jia' }, { k: 'rail', h: 0.045 }, { k: 'lattice', h: 'auto' },
    { k: 'rail', h: 0.045 }, { k: 'panel', h: 0.10, style: 'jia' }, { k: 'rail', h: 0.055 }],
  // 半窗 h=2.444 on the 捺槛 (0.553): rails register with the 长窗 above y 0.85
  half: [{ k: 'rail', h: 0.055 }, { k: 'panel', h: 0.155, style: 'jia' }, { k: 'rail', h: 0.045 }, { k: 'panel', h: 0.12, style: 'jia' },
    { k: 'rail', h: 0.045 }, { k: 'lattice', h: 'auto' }, { k: 'rail', h: 0.045 }, { k: 'panel', h: 0.10, style: 'jia' }, { k: 'rail', h: 0.055 }],
  // 纱槅 h=2.594
  sha: [{ k: 'rail', h: 0.05 }, { k: 'panel', h: 0.10, style: 'jia' }, { k: 'rail', h: 0.04 }, { k: 'panel', h: 0.42, style: 'qun' },
    { k: 'rail', h: 0.04 }, { k: 'panel', h: 0.10, style: 'jia' }, { k: 'rail', h: 0.04 }, { k: 'lattice', h: 'auto' },
    { k: 'rail', h: 0.04 }, { k: 'panel', h: 0.09, style: 'jia' }, { k: 'rail', h: 0.05 }],
};
SEG.yusai = SEG.sha.map((g) => (g.k === 'lattice' ? { k: 'panel', h: 'auto', style: 'jia' } : g));

// ---------------------------------------------------------------- r6: true scribe to hall_frame's 鼓磴
// hall_frame stands every column on a 腰鼓 drum (hall_frame/drum.js: R = 1.42 r0, height 0.18 / 0.165, 侧脚 lean). r5 cut
// the timber that met a drum into ~4 mm box cells (stair-stepped voxel notches, a5-arch#3 / a5-detail#10). r6: the
// member is emitted by the normal chamfered box() with the faces near the drum tessellated (2.5 mm, only ACROSS the
// projection axis) and every vertex inside the drum's envelope (+1.5 mm scribe clearance) projected back onto it along
// the member's own axis:
//   'seat' (posts: 抱框 / partition posts): straight down -> the post foot is scribed over the drum shoulder and belly;
//   'cope' (sills, 须弥墩 tiers): along the member -> one smooth cut following the 腰鼓 profile (vertical below the belly).
// Faces parallel to the projection stay exactly planar, so the scribe line is a smooth curve; nothing else changes.
const CLR = 0.0015, STEP = 0.0025;
/** debug / node harness: set SCRIBE.log = [] before buildJoinery to get one record per scribed member */
export const SCRIBE = { log: null };
let DRUMS = [];
/** monotone (cumulative max from the top) envelope of a drum profile: timber never undercuts the belly */
function envOf(D) {
  const ys = D.st.map((p) => p[1]), rs = D.st.map((p) => p[0]);
  for (let i = rs.length - 2; i >= 0; i--) rs[i] = Math.max(rs[i], rs[i + 1]);
  return { ys, rs, top: D.base, rTop: rs[rs.length - 1], R: rs[0] };
}
/** envelope radius (+CLR) at height y above the floor; -1 above the drum */
function envRad(E, y) {
  if (y > E.top + CLR) return -1;
  const { ys, rs } = E;
  if (y >= ys[ys.length - 1]) return E.rTop + CLR;
  if (y <= ys[0]) return rs[0] + CLR;
  for (let i = 1; i < ys.length; i++) if (y <= ys[i]) return rs[i - 1] + (rs[i] - rs[i - 1]) * (y - ys[i - 1]) / Math.max(1e-9, ys[i] - ys[i - 1]) + CLR;
  return E.rTop + CLR;
}
/** height (+CLR) of the envelope at horizontal distance d from the axis; -Infinity clear of the drum */
function envTop(E, d) {
  const { ys, rs } = E, n = ys.length;
  if (d > rs[0] + CLR) return -Infinity;
  if (d <= rs[n - 1] + CLR) return E.top + CLR;
  for (let i = n - 2; i >= 0; i--) {
    if (rs[i] + CLR >= d) {   // rad(ys[i]) >= d > rad(ys[i + 1])
      const t = (rs[i] + CLR - d) / Math.max(1e-9, rs[i] - rs[i + 1]);
      return ys[i] + (ys[i + 1] - ys[i]) * t;
    }
  }
  return ys[0];
}
/** project a local point (array, mutated) out of every drum hit; cl[i] = limit along hit i's axis (local y / a), or null */
function scribePoint(v, hits, cl) {
  for (let i = 0; i < hits.length; i++) {
    const h = hits[i], clampA = cl[i];
    const rx = v[0] - h.cx, rz = v[2] - h.cz, yl = v[1] - h.cy;
    if (h.seat) {
      const ht = envTop(h.E, Math.hypot(rx, rz));
      if (yl < ht) v[1] = Math.min(h.cy + ht, clampA ?? h.yMax);
    } else {
      const rad = envRad(h.E, yl);
      if (rad <= 0) continue;
      const a = rx * h.ax + rz * h.az, l = -rx * h.az + rz * h.ax;
      if (Math.abs(l) >= rad) continue;
      const s = Math.sqrt(rad * rad - l * l);
      if (a >= s) continue;
      const an = Math.min(s, clampA ?? h.aMax);
      v[0] = h.cx + an * h.ax - l * h.az; v[2] = h.cz + an * h.az + l * h.ax;
    }
  }
  return v;
}
const _t1 = new THREE.Vector3(), _t2 = new THREE.Vector3();
/** B.face replacement while a scribed box is emitted (pts / n / uvs local; box faces are parallelograms with affine UVs) */
function scribeFace(f0, B, hits, b, pts, n, uvs, col, uv1s, glows) {
  // (r6 it2: every face argument is forwarded - leaves pass paper uv1 / glow per vertex; faces emitted inside a nested
  // push are in another frame than the hits and pass through untouched)
  if (hits.depth !== undefined && B._stack.length !== hits.depth) return f0.call(B, b, pts, n, uvs, col, uv1s, glows);
  // cheap early out (a whole 长窗 leaf runs through here: almost every face is above the drums)
  let yLo = pts[0][1];
  for (let i = 1; i < pts.length; i++) if (pts[i][1] < yLo) yLo = pts[i][1];
  if (yLo > hits.yTop) return f0.call(B, b, pts, n, uvs, col, uv1s, glows);
  let ymin = Infinity, x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const p of pts) { ymin = Math.min(ymin, p[1]); x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); z0 = Math.min(z0, p[2]); z1 = Math.max(z1, p[2]); }
  const act = hits.filter((h) => ymin - h.cy <= h.E.top + CLR && Math.hypot(Math.max(x0 - h.cx, 0, h.cx - x1), Math.max(z0 - h.cz, 0, h.cz - z1)) < h.E.R + CLR);
  if (!act.length) return f0.call(B, b, pts, n, uvs, col, uv1s, glows);
  const h0 = act[0], A = h0.A;
  const nA = Math.abs(n[0] * A[0] + n[1] * A[1] + n[2] * A[2]);
  // clamp along the axis: faces parallel to it never fold past their own far edge; end faces may travel the member
  const clampA = act.map((h) => (nA >= 0.5 ? null : h.seat ? Math.max(...pts.map((p) => p[1])) : Math.max(...pts.map((p) => (p[0] - h.cx) * h.ax + (p[2] - h.cz) * h.az))));
  const m = pts.length, P0 = pts[0], P1 = pts[1], P3 = pts[m - 1];
  const E1 = [P1[0] - P0[0], P1[1] - P0[1], P1[2] - P0[2]], E2 = [P3[0] - P0[0], P3[1] - P0[1], P3[2] - P0[2]];
  const dot = (a, c) => a[0] * c[0] + a[1] * c[1] + a[2] * c[2];
  const a11 = dot(E1, E1), a12 = dot(E1, E2), a22 = dot(E2, E2), det = a11 * a22 - a12 * a12;
  const stAt = (v) => { // affine (s, t) of a (projected) point, measured in the ORIGINAL face plane
    if (Math.abs(det) < 1e-16) return [0, 0];
    const X = [v[0] - P0[0], v[1] - P0[1], v[2] - P0[2]];
    const b1 = dot(X, E1), b2 = dot(X, E2);
    return [(b1 * a22 - b2 * a12) / det, (b2 * a11 - b1 * a12) / det];
  };
  // any per-vertex attribute (uv / uv1 / glow / colour) interpolated from the face corners 0, 1 and m-1
  const lerpA = (A, st) => A[0].map((a0, k) => a0 + st[0] * (A[1][k] - a0) + st[1] * (A[m - 1][k] - a0));
  const cols = Array.isArray(col[0]) ? col : null;
  const emit = (Q) => { // one triangle; planar faces keep n, curved (end / seat) faces get their facet normal
    _t1.set(Q[1][0] - Q[0][0], Q[1][1] - Q[0][1], Q[1][2] - Q[0][2]); _t2.set(Q[2][0] - Q[0][0], Q[2][1] - Q[0][1], Q[2][2] - Q[0][2]);
    _t1.cross(_t2);
    const L = _t1.length();
    if (L < 2e-9) return;
    let nn = n;
    if (nA >= 0.05) { if (_t1.x * n[0] + _t1.y * n[1] + _t1.z * n[2] < 0) _t1.negate(); nn = [_t1.x / L, _t1.y / L, _t1.z / L]; }
    const ST = Q.map(stAt);
    f0.call(B, b, Q, nn, ST.map((st) => lerpA(uvs, st)), cols ? ST.map((st) => lerpA(cols, st)) : col,
      uv1s ? ST.map((st) => lerpA(uv1s, st)) : null, glows ? ST.map((st) => lerpA(glows, st)) : null);
  };
  if (m === 3) { emit(pts.map((p) => scribePoint(p.slice(), act, clampA))); return; }
  const perp = (e) => { const d = dot(e, A); return Math.sqrt(Math.max(0, dot(e, e) - d * d)); };
  const n1 = Math.min(96, Math.max(1, Math.ceil(perp(E1) / STEP - 1e-6))), n2 = Math.min(96, Math.max(1, Math.ceil(perp(E2) / STEP - 1e-6)));
  const P2 = pts[2], G = [];
  for (let j = 0; j <= n2; j++) for (let i = 0; i <= n1; i++) {
    const s = i / n1, t = j / n2, w0 = (1 - s) * (1 - t), w1 = s * (1 - t), w2 = s * t, w3 = (1 - s) * t;
    G.push(scribePoint([0, 1, 2].map((k) => w0 * P0[k] + w1 * P1[k] + w2 * P2[k] + w3 * P3[k]), act, clampA));
  }
  for (let j = 0; j < n2; j++) for (let i = 0; i < n1; i++) {
    const a = G[j * (n1 + 1) + i], bq = G[j * (n1 + 1) + i + 1], c = G[(j + 1) * (n1 + 1) + i + 1], d = G[(j + 1) * (n1 + 1) + i];
    emit([a, bq, c]); emit([a, c, d]);
  }
}
const _dv = new THREE.Vector3(), _dm = new THREE.Matrix4();
/** drums whose envelope reaches the local AABB (current B frame): [{ D, E, cx, cy, cz }] (drum foot in local coords) */
function drumHits(B, x0, y0, z0, x1, y1, z1) {
  const hits = [];
  if (!DRUMS.length) return hits;
  _dm.copy(B.M).invert();
  for (const D of DRUMS) {
    _dv.set(D.x, 0, D.z).applyMatrix4(_dm);
    if (y0 - _dv.y >= D.E.top + CLR) continue;
    if (Math.hypot(Math.max(x0 - _dv.x, 0, _dv.x - x1), Math.max(z0 - _dv.z, 0, _dv.z - z1)) >= D.E.R + CLR) continue;
    hits.push({ D, E: D.E, cx: _dv.x, cy: _dv.y, cz: _dv.z });
  }
  return hits;
}
/** run emit() with B.face scribing every face of the current frame that reaches into one of the hits' drums */
function withScribe(B, hits, box, emit) {
  if (SCRIBE.log) SCRIBE.log.push({ M: B.M.elements.slice(), box, hits: hits.map((h) => ({ drum: [h.D.x, h.D.z], mode: h.seat ? 'seat' : 'cope', axis: h.A })) });
  hits.depth = B._stack.length;
  hits.yTop = Math.max(...hits.map((h) => h.cy + h.E.top + CLR));
  const f0 = Object.getPrototypeOf(B).face;
  B.face = function (b, pts, n, uvs, col, uv1s, glows) { scribeFace(f0, this, hits, b, pts, n, uvs, col, uv1s, glows); };
  // (restore by assignment: `delete` would drop the Builder into V8 dictionary mode and slow every later emit ~2x)
  try { emit(); } finally { B.face = f0; }
}
/** axis-aligned chamfered box (B.box) whose parts inside a 鼓磴 are scribed to it (see above) */
function boxS(B, Kb, x0, y0, z0, x1, y1, z1, o = {}) {
  if (x1 < x0) [x0, x1] = [x1, x0];
  if (z1 < z0) [z0, z1] = [z1, z0];
  const hits = drumHits(B, x0, y0, z0, x1, y1, z1);
  if (!hits.length) return B.box(Kb, x0, y0, z0, x1, y1, z1, o);
  const ex = x1 - x0, ez = z1 - z0, ey = y1 - y0;
  for (const h of hits) {
    if (ey > 2.5 * Math.max(ex, ez)) { h.seat = true; h.A = [0, 1, 0]; h.yMax = y1; }
    else {
      const alongX = ex >= ez, sg = (alongX ? (x0 + x1) / 2 - h.cx : (z0 + z1) / 2 - h.cz) >= 0 ? 1 : -1;
      h.ax = alongX ? sg : 0; h.az = alongX ? 0 : sg; h.A = [h.ax, 0, h.az];
      h.aMax = (alongX ? (sg > 0 ? x1 - h.cx : h.cx - x0) : (sg > 0 ? z1 - h.cz : h.cz - z0)) - 0.001;
    }
  }
  withScribe(B, hits, [x0, y0, z0, x1, y1, z1], () => B.box(Kb, x0, y0, z0, x1, y1, z1, o));
}
/**
 * r6 it2: everything emit() builds in the current frame (a whole 长窗 leaf + its pivots) is coped along local x away
 * from any 鼓磴 that reaches the local box [x0..z1] (the hinge stile's foot): the END leaves of the front 长窗 stand
 * beside the step-column drums, whose belly runs ~1 cm past the 抱框 face at the leaf's foot (inventory: 7 mm into it)
 */
function scribeX(B, box, emit) {
  const [x0, y0, z0, x1, y1, z1] = box;
  const hits = drumHits(B, x0, y0, z0, x1, y1, z1);
  if (!hits.length) return emit();
  for (const h of hits) {
    const sg = (x0 + x1) / 2 - h.cx >= 0 ? 1 : -1;
    h.ax = sg; h.az = 0; h.A = [sg, 0, 0];
    h.aMax = (sg > 0 ? x1 - h.cx : h.cx - x0) - 0.001;
  }
  withScribe(B, hits, box, emit);
}

/** AABB (local) of a leaf w*h*t placed by matrix M (leaf frame x 0..w, y 0..h, z ±t/2). */
function aabb(M, w, h, t) {
  const box = new THREE.Box3();
  for (const x of [0, w]) for (const y of [0, h]) for (const z of [-t / 2, t / 2]) box.expandByPoint(new THREE.Vector3(x, y, z).applyMatrix4(M));
  return [box.min.x, box.min.y, box.min.z, box.max.x, box.max.y, box.max.z];
}

// r5: a generator — it yields between sections so the caller can give the main thread back (ctx.yield, rule < 200 ms)
export function* buildJoinery(ctx, B, K, A) {
  const PT = [];
  const R = rng(5150);
  const tint = (amt = 0.035) => { const k = 1 + (R() - 0.5) * 2 * amt; return [k * (1 + (R() - 0.5) * 0.025), k, k * (1 + (R() - 0.5) * 0.035)]; };
  const obst = [];   // local AABBs [x0,y0,z0,x1,y1,z1]
  const walk = [];   // local walkable boxes
  const front = { lat: new Split(K.latE, K.latI, [0, 0, -1]), pan: new Split(K.panE, K.panI, [0, 0, -1]), frm: new Split(K.frmE, K.frmI, [0, 0, -1]), paperOut: K.paperOut, paperIn: K.paperIn, dust: K.plasterI };
  const rearOpen = { lat: K.latI, pan: K.panI, frm: K.frmI, metal: K.metal };   // open leaves stand inside the 后廊
  const frontOpen = { lat: K.latI, pan: K.panI, frm: K.frmI, paperOut: K.paperOut, paperIn: K.paperIn, dust: K.plasterI };   // open 长窗 stand inside the hall
  const rear = { lat: new Split(K.latE, K.latI, [0, 0, 1]), pan: new Split(K.panE, K.panI, [0, 0, 1]), frm: new Split(K.frmE, K.frmI, [0, 0, 1]), paperOut: K.paperOut, paperIn: K.paperIn, metal: K.metal, dust: K.plasterI };
  const inner = { lat: K.latI, pan: K.panI, frm: K.frmI, gauze: K.gauze, dust: K.plasterI };
  const ext = { lat: K.latE, pan: K.panE, frm: K.frmE };
  DRUMS = hallDrums(ctx.layout.HALL).map((D) => ({ ...D, E: envOf(D) }));
  const fb = (Kb, x0, y0, z0, x1, y1, z1, grain, o = {}) => boxS(B, Kb, x0, y0, z0, x1, y1, z1, { grain, c: o.c ?? 0.006, col: o.col || tint(0.03), uOff: R() * 3, vOff: R() * 3, ...o });

  const soot = (y) => THREE.MathUtils.smoothstep(y, 2.2, 3.7) * (0.8 + 0.2 * noise.noise2(y * 3.1, 7.7));
  // exterior shade: splash/grime darkening near the floor and slight weathering on the outward faces
  const facadeShade = (outDir) => (p, n, c) => {
    const y = p.y;
    let k = 0.78 + 0.22 * THREE.MathUtils.smoothstep(y, 0.0, 0.55);
    const out = n.x * outDir[0] + n.y * outDir[1] + n.z * outDir[2];
    if (out > 0.5) k *= 0.96 + 0.04 * THREE.MathUtils.smoothstep(y, 0.3, 2.5); // sun/rain-faded outer faces slightly greyer
    const grey = out > 0.5 ? 0.04 : 0;
    const L = (c[0] + c[1] + c[2]) / 3;
    // r5 detail#6: room-side faces of the upper parts (上夹堂, 横风窗, 中槛 / 上槛) carry lamp / incense soot toward the roof
    const so = out < -0.5 ? soot(y) : 0;
    return [(c[0] * (1 - grey) + L * grey) * k * (1 - 0.24 * so), (c[1] * (1 - grey) + L * grey) * k * (1 - 0.22 * so), (c[2] * (1 - grey) + L * grey) * k * 0.99 * (1 - 0.19 * so)];
  };
  // r5 detail#6: soot from lamps, candles and incense darkens the interior joinery toward the roof (横披, 走马板, 屏门 head)
  const innerShade = (p, n, c) => { const k = 0.86 + 0.14 * THREE.MathUtils.smoothstep(p.y, 0.0, 0.45), so = soot(p.y); return [c[0] * k * (1 - 0.24 * so), c[1] * k * (1 - 0.22 * so), c[2] * k * (1 - 0.19 * so)]; };
  // r3b: sills / thresholds: feet wear the lacquer off the top and the arrises (paler, greyer bare fir), most where
  // people step over (|local x - cx| < halfW), patchy; a dirt line where the sill meets the floor. Wraps B.shade.
  const wornSill = (cx, halfW, amt = 1) => {
    const prev = B.shade, Mi = B.M.clone().invert(), q = new THREE.Vector3();
    return (p, n, c) => {
      const c0 = prev ? prev(p, n, c) : c;
      q.copy(p).applyMatrix4(Mi);
      const N = noise.noise3(q.x * 13 + 1.7, q.y * 13, q.z * 13), N2 = noise.noise3(q.x * 41, q.y * 41 + 3.3, q.z * 41);
      const d = Math.abs(q.x - cx) / halfW, k = Math.max(0, 1 - d * d);
      let r = 1, g = 1, b = 1;
      if (n.y > 0.3) {
        const w = amt * (0.3 + 0.7 * k) * (0.5 + 0.5 * (0.5 + 0.5 * N)) * (0.8 + 0.2 * N2);
        r *= 1 + 1.45 * w; g *= 1 + 1.5 * w; b *= 1 + 1.65 * w;
      } else if (q.y < 0.035) { const w = 1 - q.y / 0.035; r *= 1 - 0.32 * w; g *= 1 - 0.32 * w; b *= 1 - 0.3 * w; }
      return [c0[0] * r, c0[1] * g, c0[2] * b];
    };
  };

  // r5 arch#19: chamfers of the lacquered joinery are barely lighter than the faces (no glossy bevel line on every moulding)
  const edgeK0 = B.edgeK; B.edgeK = 1.035;
  PT.push(['front0', performance.now()]);
  // ================================================================== FRONT FAÇADE (zr = 2.8)
  B.shade = facadeShade([0, 0, 1]);
  const fz0 = 2.74, fz1 = 2.86, LZ = 2.7725, LT = 0.055;
  // ---- 明间 槛框
  fb(front.frm, -2.13, 0, fz0, -2.05, 3.62, fz1, 'y');
  fb(front.frm, 2.05, 0, fz0, 2.13, 3.62, fz1, 'y');
  // 下槛 (threshold): the stretch under the open pair is worn hollow by feet and lighter from wear
  { const sv = B.shade; B.shade = wornSill(0, 1.1);
    fb(front.frm, -2.05, 0, 2.715, -0.66, 0.10, 2.885, 'x', { c: 0.01, seg: 0.04 });
    fb(front.frm, 0.66, 0, 2.715, 2.05, 0.10, 2.885, 'x', { c: 0.01, seg: 0.04 });
    B.slab(front.frm, -0.66, 0, 2.715, 0.66, 0.10, 2.885, { c: 0.012, nx: 24, nz: 4, grain: 'x', col: tint(0.02).map((v) => v * 1.06), uOff: R() * 3, vOff: R() * 3,
      dish: (x, z) => -0.011 * Math.exp(-(x * x) / (2 * 0.3 * 0.3)) * (1 - 0.45 * ((z - 2.8) / 0.085) ** 2) });
    B.shade = sv; }
  walk.push([-2.05, 0, 2.715, 2.05, 0.095, 2.885]);
  fb(front.frm, -2.05, 3.0, fz0, 2.05, 3.10, fz1, 'x');                  // 中槛
  fb(front.frm, -2.05, 3.55, fz0, 2.05, 3.62, fz1, 'x');                 // 上槛
  for (const x of [-0.72, 0.72]) fb(front.frm, x - 0.03, 3.10, fz0 + 0.012, x + 0.03, 3.55, fz1 - 0.012, 'y');
  // 连楹 (pivot rail behind the 中槛) + 门臼 blocks for the leaves
  fb(front.frm, -2.05, 3.0, 2.685, 2.05, 3.07, 2.74, 'x', { c: 0.008 });
  // ---- transoms 横风窗 (lantern-frame lattice, paper)
  // r3: 横风窗 plainer than the 挂落 (plain 柳条 strips, 1.5 cm on ~7 cm), so the porch reads 挂落 > 长窗 > transom
  const transomPat = (W, Hh) => LAT.liutiao(W, Hh, { vSpacing: 0.07, hSpacing: 0.17, w: 0.015 });
  const transom = (Kt, xa, xb, ya, yb, zc, M0) => {
    const w = xb - xa - 0.004, h = yb - ya - 0.004;
    B.push(mul(M0 || new THREE.Matrix4(), trans(xa + 0.002, ya + 0.002, zc)));
    buildSash(B, Kt, { w, h, fw: 0.036, t: 0.04, pattern: transomPat, key: `tr${w.toFixed(3)}x${h.toFixed(3)}`, field: A.paperField, tint: tint(), rnd: R, latZ: [-0.003, 0.017] });
    B.pop();
  };
  for (const [xa, xb] of [[-2.05, -0.75], [-0.69, 0.69], [0.75, 2.05]]) transom(front, xa, xb, 3.10, 3.55, 2.79);
  // ---- 长窗 6 leaves, centre pair open inward on their outer-edge pivots
  // r5 detail#16: 步步锦 — rings of thin flush strips stepping in to a small centre pane, 工字 ties, ~6-7 cm steps (7 openings
  // across the 0.52 m 心仔, 4 units up the leaf), 1.5 cm strips. (r3: 宫式 4 x 12 of framed squares read coarse / chunky)
  const longPat = (W, Hh) => LAT.bubujin(W, Hh, { rings: 3, core: 0.055, w: 0.015 });
  const widths = [0.665, 0.665, 0.72, 0.72, 0.665, 0.665];
  let x = -2.05;
  widths.forEach((wd, i) => {
    const xa = x + 0.0015, w = wd - 0.003, h = 2.894, y0 = 0.103;
    const L = { w, h, t: LT, s: 0.058, segs: SEG.long.map((g) => (g.k === 'lattice' ? { ...g, pattern: longPat, key: `L${w.toFixed(3)}` } : g)), field: A.paperField, tint: tint(), rnd: R, hinge: i % 2 ? 'R' : 'L', pull: 0.765, flatBars: true };
    let M;
    if (i === 2) M = mul(trans(xa, y0, LZ - LT / 2), rotY(95 * D), trans(0, 0, LT / 2));
    else if (i === 3) M = mul(trans(xa + w, y0, LZ - LT / 2), rotY(-88 * D), trans(-w, 0, LT / 2));
    else M = mul(trans(xa, y0, LZ), rotY((R() - 0.5) * 0.006));   // closed leaves hang a hair out of true
    // open leaves stand inside the hall: every face goes to the interior buckets (r2 routed their side-facing
    // faces to the exterior buckets -> full sky IBL -> the open leaf read pale orange-tan against the frame)
    const KL = i === 2 || i === 3 ? frontOpen : front;
    B.push(M);
    if (i === 0 || i === 5) {
      // r6 it2: the END leaves hang beside the step-column 鼓磴: the hinge stile's foot is scribed to the drum belly
      // (cope along the leaf, ~1 cm at the porch face fading to nothing inside) and the iron-shod pivot sits 12 mm
      // further into the stile so its collar clears the stone (it ran 4.6 mm into it)
      const sx = i === 0 ? [0, 0.06] : [w - 0.06, w];
      scribeX(B, [sx[0], 0, -LT / 2 - 0.002, sx[1], 0.09, LT / 2 + 0.002], () => {
        buildLeaf(B, KL, L); pivots(B, K.metal, w, h, LT, i % 2 ? 'R' : 'L', 0, 0.026);
      });
    } else { buildLeaf(B, KL, L); pivots(B, K.metal, w, h, LT, i % 2 ? 'R' : 'L', i === 2 || i === 3 ? -1 : 0); }
    B.pop();
    if (i !== 0 && i !== 5) { // 门臼 socket block behind the 下槛 under the hinge stile (r5 detail#21: a chamfered, worn
      // block with an iron-lined socket on top, not a plain cube). r6 (a5-arch#3 "stray block"): the END leaves have no
      // block: the 鼓磴 fills that corner, so their pins drop straight into the 下槛 (r5 trimmed the block against the drum
      // and left a lone stub standing on the floor beside it)
      const hx = i % 2 ? xa + w - 0.014 : xa + 0.014;
      fb(front.frm, hx - 0.045, 0, 2.645, hx + 0.045, 0.056, 2.716, 'x', { c: 0.012 });
      B.rod(K.metal, [hx, 0.0565, 2.68], [hx, 0.0535, 2.68], 0.013, { col: [0.55, 0.53, 0.5], n: 10, caps: true });
      B.rod(K.metal, [hx, 0.0572, 2.68], [hx, 0.0545, 2.68], 0.0075, { col: [0.12, 0.11, 0.1], n: 8, caps: true });
    }
    const WL = (v) => { if (L.warpFn) L.warpFn(v); return v.applyMatrix4(M); };   // r3b: leaf-local point on the warped leaf
    if (i === 2 || i === 3) {
      obst.push(aabb(M, w, h, LT));
      // 风钩 wind hook: iron rod from the open leaf's free stile to an eye on the neighbouring leaf
      const pA = WL(new THREE.Vector3(i === 2 ? w - 0.03 : 0.03, 1.02, -LT / 2));
      const pB = i === 2 ? new THREE.Vector3(xa - 0.05, 1.02, LZ - LT / 2 - 0.004) : new THREE.Vector3(xa + w + 0.05, 1.02, LZ - LT / 2 - 0.004);
      B.rod(K.metal, pA.toArray(), pB.toArray(), 0.0035, { col: [0.85, 0.85, 0.85] });
      B.rod(K.metal, pB.toArray(), [pB.x, pB.y, pB.z + 0.012], 0.006, { col: [0.85, 0.85, 0.85], caps: true });
    }
    { // brass pull (铜拉手) on the 中夹堂 rail, both faces, at the FREE (meeting) edge of every leaf
      // (r3b: leaves pair up (0|1)(2|3)(4|5) and meet in the middle of each pair; r3a had the pulls of leaves 1 and 4
      // on their hinge stiles)
      const ex = i % 2 ? 0.03 : w - 0.03;
      for (const sd of [1, -1]) {
        const c0 = WL(new THREE.Vector3(ex, 0.765, sd * (LT / 2) - sd * 0.001));
        const c1 = WL(new THREE.Vector3(ex, 0.765, sd * (LT / 2 + 0.004)));
        B.rod(K.brass, c0.toArray(), c1.toArray(), 0.018, { col: [1, 1, 1], caps: true, n: 10 });
        const k0 = WL(new THREE.Vector3(ex, 0.765, sd * (LT / 2 + 0.004))), k1 = WL(new THREE.Vector3(ex, 0.765, sd * (LT / 2 + 0.02)));
        B.rod(K.brass, k0.toArray(), k1.toArray(), 0.006, { col: [1, 1, 1], caps: true });
      }
    }
    x += wd;
  });
  obst.push([-2.13, 0.1, fz0, -0.72, 3.0, fz1], [0.72, 0.1, fz0, 2.13, 3.0, fz1]);

  yield;
  PT.push(['halfwin', performance.now()]);
  // ---- 次间: 槛墙 + 4 半窗 each side
  // 次间 半窗: related but plainer Ming 变柳条 (staggered strips on a 6.6 x 15 cm module), so the 明间 宫式 leads
  const halfPat = (W, Hh) => LAT.liutiaoStagger(W, Hh, { vSpacing: 0.066, hSpacing: 0.15, w: 0.015 });
  for (const sgn of [1, -1]) {
    const X = (a, b) => (sgn > 0 ? [a, b] : [-b, -a]);
    const [ka, kb] = X(2.37, 2.45), [kc, kd] = X(5.67, 5.75);
    fb(front.frm, ka, 0.55, fz0, kb, 3.62, fz1, 'y');
    fb(front.frm, kc, 0.55, fz0, kd, 3.62, fz1, 'y');
    const [ra, rb] = X(2.45, 5.67);
    fb(front.frm, ra, 3.0, fz0, rb, 3.10, fz1, 'x');
    fb(front.frm, ra, 3.55, fz0, rb, 3.62, fz1, 'x');
    const lw = (5.67 - 2.45) / 4;
    const [ja, jb] = X(2.45 + 2 * lw - 0.03, 2.45 + 2 * lw + 0.03);
    fb(front.frm, ja, 3.10, fz0 + 0.012, jb, 3.55, fz1 - 0.012, 'y');
    transom(front, ra, ja, 3.10, 3.55, 2.79);
    transom(front, jb, rb, 3.10, 3.55, 2.79);
    // 槛墙 (sill wall): brick core, 砖细 panel facing outside, plaster inside, wooden 捺槛 on top
    const [wa, wb] = X(2.40, 5.80);
    B.shade = null;
    B.box(K.brick, wa, 0.0, 2.69, wb, 0.49, 2.905, { c: 0.004, col: [0.9, 0.9, 0.9], grain: 'x', skip: 'ny' });
    B.box(K.plasterI, wa, 0.0, 2.672, wb, 0.49, 2.69, { c: 0.002, col: [1, 1, 1], grain: 'x', skip: 'ny,pz' });
    // 砖细: plinth, moulded border, panel of cut 方砖
    B.box(K.tileE, wa, 0.0, 2.88, wb, 0.065, 2.93, { c: 0.008, col: [1.2, 1.2, 1.19], grain: 'x', skip: 'ny' });
    const pa = Math.min(wa, wb) + 0.06, pb = Math.max(wa, wb) - 0.06;
    const MB = 0.045;
    B.box(K.tileE, pa, 0.065, 2.90, pb, 0.065 + MB, 2.925, { c: 0.009, col: [1.32, 1.32, 1.3], grain: 'x' });
    B.box(K.tileE, pa, 0.49 - MB, 2.90, pb, 0.49, 2.925, { c: 0.009, col: [1.32, 1.32, 1.3], grain: 'x' });
    B.box(K.tileE, pa, 0.065 + MB, 2.90, pa + MB, 0.49 - MB, 2.925, { c: 0.009, col: [1.32, 1.32, 1.3], grain: 'y' });
    B.box(K.tileE, pb - MB, 0.065 + MB, 2.90, pb, 0.49 - MB, 2.925, { c: 0.009, col: [1.32, 1.32, 1.3], grain: 'y' });
    const ia = pa + MB + 0.004, ib = pb - MB - 0.004;
    const nT = Math.round((ib - ia) / 0.40);
    for (let k = 0; k < nT; k++) {
      const ta = ia + (ib - ia) * k / nT, tb = ia + (ib - ia) * (k + 1) / nT;
      const kk = 1.22 + R() * 0.1;     // 水磨砖: lighter, finer grey than the floor 金砖
      B.box(K.tileE, ta + 0.0012, 0.065 + MB + 0.004, 2.902, tb - 0.0012, 0.49 - MB - 0.004, 2.912, { c: 0.0015, col: [kk, kk, kk * 0.99], grain: 'x', uOff: -ta + (R() < 0.5 ? 0 : 0.4), vOff: R() * 0.4 });
    }
    B.shade = facadeShade([0, 0, 1]);
    { const sv = B.shade; B.shade = wornSill((wa + wb) / 2, 9, 0.3); fb(front.frm, wa, 0.49, 2.655, wb, 0.553, 2.945, 'x', { c: 0.012, seg: 0.05 }); B.shade = sv; }  // 捺槛 (r3b: worn top)
    obst.push([Math.min(wa, wb), 0, 2.655, Math.max(wa, wb), 3.0, 2.945]);
    // 半窗 leaves
    for (let i = 0; i < 4; i++) {
      const la = (sgn > 0 ? 2.45 : -5.67) + i * lw + 0.0015, w = lw - 0.003;
      const L = { w, h: 2.444, t: LT, s: 0.058, segs: SEG.half.map((g) => (g.k === 'lattice' ? { ...g, pattern: halfPat, key: `H${w.toFixed(3)}` } : g)), field: A.paperField, tint: tint(), rnd: R, hinge: i % 2 ? 'R' : 'L', pull: 0.45 };
      B.push(mul(trans(la, 0.553, LZ), rotY((R() - 0.5) * 0.006))); buildLeaf(B, front, L); B.pop();
    }
  }

  yield;
  PT.push(['partitions', performance.now()]);
  // ================================================================== INTERIOR PARTITIONS (xr = ±2.25)
  B.shade = innerShade;
  const shaPat = (W, Hh) => LAT.denglong(W, Hh, { band: 0.046, tie: 0.085, w: 0.015 });
  const hpPat = (W, Hh) => LAT.liutiao(W, Hh, { vSpacing: 0.09, hSpacing: 0.2 });
  const ME = mul(trans(2.25, 0, 0), rotY(-Math.PI / 2));   // local x = zr, local +z -> hall (−x)
  const MW = mul(trans(-2.25, 0, 0), rotY(Math.PI / 2));   // local x = −zr, local +z -> hall (+x)
  const LST = 0.05;      // 纱槅 leaf thickness
  const gauzeFieldFor = (front, back) => (info) => {
    const c = info.pat.clear ? [info.pat.clear[0] + info.bw, info.pat.clear[1] + info.bw, info.pat.clear[2] + info.bw, info.pat.clear[3] + info.bw] : null;
    return { gauzeF: A.gauze(info.W, info.H, front, c), gauzeB: A.gauze(info.W, info.H, back, c) };
  };
  const sashGauze = (info) => ({ gauzeF: A.gauzePlain(info.W, info.H), gauzeB: A.gauzePlain(info.W, info.H) });

  /** common 槛框 + 横披 + 走马板 of a side partition in its local frame (x along, +z hall side) */
  const partitionHead = () => {
    fb(inner.frm, 2.59, 0, -0.05, 2.67, 3.30, 0.05, 'y');
    fb(inner.frm, -2.67, 0, -0.05, -2.59, 3.30, 0.05, 'y');
    fb(inner.frm, -2.59, 2.70, -0.046, 2.59, 2.78, 0.046, 'x');     // 中槛
    fb(inner.frm, -2.59, 3.22, -0.046, 2.59, 3.30, 0.046, 'x');     // 上槛 (below the 梁垫 / 蒲鞋头)
    const pw = 0.05, n = 3, span = 5.18 - (n - 1) * pw, fw = span / n;
    let xx = -2.59;
    for (let i = 0; i < n; i++) {
      const a = xx, b = xx + fw;
      B.push(trans(a + 0.002, 2.782, 0));
      buildSash(B, inner, { w: fw - 0.004, h: 3.22 - 2.78 - 0.004, fw: 0.034, t: 0.04, double: true, pattern: hpPat, key: 'hp', field: sashGauze, tint: tint(), rnd: R });
      B.pop();
      if (i < n - 1) fb(inner.frm, b, 2.78, -0.04, b + pw, 3.22, 0.04, 'y');
      xx = b + pw;
    }
    // 走马板 above the 上槛, scribed to the cambered 大梁 between the two 梁垫 tips (|x| < 2.13). Within
    // |x| 2.13..2.65 the partition stops at the 上槛 (y 3.30): hall_frame's 蒲鞋头 sits on it and the 梁垫
    // floats above, so the slot behind them is closed by a 垫板 set back on the side-room face.
    const XT = 2.128;
    const prof = [[-XT, 3.298], [XT, 3.298]];
    for (let i = 0; i <= 24; i++) { const xz = XT - (2 * XT * i) / 24; prof.push([xz, 3.58 + 0.045 * Math.max(0, 1 - (xz / 2.55) ** 2) - 0.003]); }
    B.extrudeZ(K.panI, prof, -0.011, 0.011, { col: tint(0.03), uOff: R() * 3 });
    for (const sx of [-1, 1]) {
      const xa = sx * XT, xb = sx * 2.665;
      B.box(K.panI, Math.min(xa, xb), 3.298, -0.098, Math.max(xa, xb), 3.468, -0.080, { grain: 'x', c: 0.003, col: tint(0.03).map((v) => v * 0.9), uOff: R() * 3, vOff: R() * 3 });
      B.box(inner.frm, Math.min(xa, xb), 3.298, -0.08, Math.max(xa, xb), 3.312, -0.046, { grain: 'x', c: 0.003, col: tint(0.03) });   // 压条 bead
    }
  };
  /** 纱槅 leaf in partition-local frame. o: { pivot:'L'|'R' (closed leaves), pull } */
  const shaLeaf = (Mp, la, lb, frontKind, backKind, open, hingeRight = false, o = {}) => {
    const w = lb - la - 0.003, h = 2.594;
    const side0 = open ? (hingeRight ? 'R' : 'L') : (o.pivot || 'L');
    const L = { w, h, t: LST, s: 0.05, double: true, segs: SEG.sha.map((g) => (g.k === 'lattice' ? { ...g, pattern: shaPat, key: 'sha' } : g)), field: gauzeFieldFor(frontKind, backKind), tint: tint(), rnd: R, carveBack: true, hinge: side0, pull: 0.792 };
    let M;
    if (open && hingeRight) M = mul(trans(lb - 0.0015, 0.103, -LST / 2), rotY(-open * D), trans(-w, 0, LST / 2));
    else if (open) M = mul(trans(la + 0.0015, 0.103, -LST / 2), rotY(open * D), trans(0, 0, LST / 2));
    else M = trans(la + 0.0015, 0.103, 0);
    B.push(M); buildLeaf(B, inner, L);
    const side = open ? (hingeRight ? 'R' : 'L') : (o.pivot || 'L');
    pivots(B, K.metal, w, h, LST, side, open ? -1 : 0);
    if (o.pull) pulls(B, K.brass, side === 'R' ? 0.026 : w - 0.026, 0.792, LST);
    B.pop();
    return mul(Mp.clone(), M);
  };
  /** 风钩: iron hook from an open leaf's free stile (leaf matrix Mleaf, hall-local) to an eye on the partition (local x eyeX). */
  const hookTo = (Mp, Mleaf, w, hingeRight, eyeX, y = 1.12) => {
    const inv = Mp.clone().invert();
    const A = new THREE.Vector3(hingeRight ? 0.03 : w - 0.03, y, -LST / 2 - 0.004).applyMatrix4(Mleaf).applyMatrix4(inv);
    const E = new THREE.Vector3(eyeX, y + 0.01, -LST / 2 - 0.006);
    B.rod(K.metal, A.toArray(), E.toArray(), 0.0032, { col: [0.8, 0.8, 0.8] });
    // eye (staple) + the hook's curl
    B.rod(K.metal, [E.x, E.y - 0.012, E.z], [E.x, E.y + 0.012, E.z], 0.0045, { col: [0.75, 0.75, 0.75], caps: true });
    B.rod(K.metal, [E.x, E.y, E.z + 0.006], [E.x, E.y, E.z - 0.012], 0.003, { col: [0.75, 0.75, 0.75], caps: true });
    const A2 = new THREE.Vector3(hingeRight ? 0.03 : w - 0.03, y, -LST / 2).applyMatrix4(Mleaf).applyMatrix4(inv);
    B.rod(K.metal, A.toArray(), A2.toArray(), 0.0042, { col: [0.75, 0.75, 0.75], caps: true });
  };

  // ---- EAST (书房): 落地罩 + 4 纱槅
  B.push(ME);
  partitionHead();
  { const sv = B.shade; B.shade = wornSill(-1.4, 5, 0.18); fb(inner.frm, -2.59, 0, -0.058, -0.28, 0.10, 0.058, 'x', { c: 0.009, seg: 0.05 }); B.shade = sv; }   // 下槛
  fb(inner.frm, -0.28, 0, -0.05, -0.20, 2.70, 0.05, 'y');                   // 间柱
  {
    const n = 4, a0 = -2.59, a1 = -0.28, lw = (a1 - a0) / n;
    for (let i = 0; i < n; i++) shaLeaf(ME, a0 + i * lw, a0 + (i + 1) * lw, { poem: 'east', idx: n - 1 - i }, { couplet: i % 2 }, 0);
  }
  buildLuodizhao(B, inner, K, R, tint);
  B.pop();
  // threshold strip in the 罩 opening (floor change tile -> boards)
  B.box(K.frmI, 2.2, -0.004, 0.1, 2.3, 0.006, 2.3, { grain: 'z', c: 0.003, col: tint(0.02) });
  obst.push([2.19, 0, -2.67, 2.31, 3.0, -0.20], [2.17, 0, 2.30, 2.33, 3.0, 2.67], [2.17, 0, -0.20, 2.33, 3.0, 0.10]);
  walk.push([2.19, 0, -2.59, 2.31, 0.10, -0.28]);

  yield;
  PT.push(['west', performance.now()]);
  // ---- WEST (卧房): 5 fixed + operable pair (BOTH leaves folded back flat into the bedroom, ~1.15 m clear) + 1 fixed + 余塞板
  B.push(MW);
  partitionHead();
  { const sv = B.shade; B.shade = wornSill(-1.0, 0.75);
    fb(inner.frm, -2.59, 0, -0.058, -1.60, 0.10, 0.058, 'x', { c: 0.009, seg: 0.05 });   // 下槛 (step over at the door)
    fb(inner.frm, -0.40, 0, -0.058, 2.59, 0.10, 0.058, 'x', { c: 0.009, seg: 0.05 });
    // the threshold under the door pair: lower, hollowed by feet, polished
    B.slab(inner.frm, -1.60, 0, -0.058, -0.40, 0.10, 0.058, { c: 0.01, nx: 22, nz: 3, grain: 'x', col: tint(0.02).map((v) => v * 1.04), uOff: R() * 3, vOff: R() * 3,
      dish: (xx) => -0.012 * Math.exp(-((xx + 1.0) ** 2) / (2 * 0.3 * 0.3)) });
    B.shade = sv; }
  {
    // zr intervals -> local x = −zr
    const Lx = (za, zb) => [-zb, -za];
    const lw = (0.40 + 2.59) / 5;
    let line = 0;
    for (let i = 0; i < 5; i++) { const [a, b] = Lx(-2.59 + i * lw, -2.59 + (i + 1) * lw); shaLeaf(MW, a, b, { poem: 'west', idx: line++ }, { couplet: 2 + (i % 2) }, 0, false, { pivot: i % 2 ? 'R' : 'L' }); if (i === 2) yield; }
    // r3: both leaves of the pair are folded right back (~170°) so they lie almost flat against the bedroom face
    // of the partition, as real 纱槅 leaves are stowed: the full ~1.15 m opening is clear and nothing stands in
    // the bedroom sightline (the r2 leaves at ~95° blocked the 卧房 POI view). A 风钩 holds each one there.
    { // rear leaf of the pair, hinged at zr 0.40 (local x −0.40), folded back over the fixed leaves (zr < 0.40)
      const [a, b] = Lx(0.40, 1.00);
      const w = b - a - 0.003, ang = 172;
      const Mw = shaLeaf(MW, a, b, { poem: 'west', idx: line++ }, { couplet: 3 }, ang, true, { pull: true });
      obst.push(aabb(Mw, w, 2.594, LST));
      hookTo(MW, Mw, w, true, -0.40 + w * Math.cos((180 - ang) * D) + 0.07);
    }
    { // front leaf of the pair, hinged at zr 1.60 (local x −1.60), folded back over the fixed leaf + 余塞板
      const [a, b] = Lx(1.00, 1.60);
      const w = b - a - 0.003, ang = 168;
      const Mw = shaLeaf(MW, a, b, { poem: 'west', idx: line++ }, { couplet: 2 }, ang, false, { pull: true });
      obst.push(aabb(Mw, w, 2.594, LST));
      hookTo(MW, Mw, w, false, -1.60 - w * Math.cos((180 - ang) * D) - 0.07);
    }
    { const [a, b] = Lx(1.60, 2.20); shaLeaf(MW, a, b, { poem: 'west', idx: line++ }, { couplet: 3 }, 0, false, { pivot: 'R' }); }
    { // 余塞板 (filler panel)
      const [a, b] = Lx(2.20, 2.59);
      const L = { w: b - a - 0.003, h: 2.594, t: LST, s: 0.05, segs: SEG.yusai, tint: tint(), rnd: R, carveBack: true };
      B.push(trans(a + 0.0015, 0.103, 0)); buildLeaf(B, inner, L); B.pop();
    }
  }
  B.pop();
  obst.push([-2.31, 0, -2.67, -2.19, 3.0, 0.40], [-2.31, 0, 1.60, -2.19, 3.0, 2.67]);
  walk.push([-2.31, 0, -2.59, -2.19, 0.10, 2.59]);

  yield;
  PT.push(['shanjian', performance.now()]);
  // ---- 卧房 山尖: the bedroom-side frame is closed above the 大梁 with lime-plastered 竹编 infill set behind
  //      the members (the 驼峰, 山界梁, 童柱 and the carved 山雾云 stay legible against it from the 堂屋);
  //      the study side stays open like its 落地罩.
  {
    const Hh = ctx.layout.HALL;
    const spec = ctx.registry?.hallFrame?.spec;
    const half = Hh.purlins.filter((p) => p.z >= 0).sort((a, b) => a.z - b.z);
    const RR = Hh.purlinDiameter / 2;
    const Tz = spec?.T || ((z) => {   // rafter top / 望砖 underside (same rule as hall_frame/spec.js)
      const az = Math.abs(z);
      let j = 0; while (j < half.length - 2 && az > half[j + 1].z) j++;
      const y0 = half[j].y + RR, y1 = half[j + 1].y + RR, sl = (y0 - y1) / (half[j + 1].z - half[j].z);
      return y0 - (az - half[j].z) * sl + 0.05 * Math.hypot(1, sl);
    });
    const yBeam = (z) => Hh.bigBeam.top + 0.018 * Math.max(0, 1 - (z / 2.5) ** 2) - 0.03;
    const prof = [];
    for (let i = 0; i <= 28; i++) { const z = -2.74 + 5.48 * i / 28; prof.push([-z, yBeam(z)]); }
    for (let i = 28; i >= 0; i--) { const z = -2.74 + 5.48 * i / 28; prof.push([-z, Tz(z) - 0.004]); }
    B.shade = null;
    const XS = -2.25 - 0.148;
    B.push(mul(trans(XS, 0, 0), rotY(Math.PI / 2)));
    B.extrudeZ(K.plasterI, prof, -0.012, 0.012, { col: [0.93, 0.92, 0.9] });
    B.pop();
    B.shade = innerShade;
  }

  // ---- rear segments (zr −2.95 .. −4.07): 板壁 (west), 板壁 with door (east)
  const meiChuanBottom = (zr) => { const t = (zr + 4.2) / 1.4; let y = 3.05 + 0.27 * t + 0.07 * Math.sin(Math.PI * t) - 0.004; if (zr > -3.25) y = Math.min(y, 3.244); return y; };
  const rearBoardTop = (Mp, xa, xb, zrOf) => { // curved board under the 眉川, local x range
    const prof = [[xa, 3.046], [xb, 3.046]];
    for (let i = 0; i <= 16; i++) { const lx = xb - (xb - xa) * i / 16; prof.push([lx, meiChuanBottom(zrOf(lx))]); }
    B.extrudeZ(K.panI, prof, -0.011, 0.011, { col: tint(0.03), uOff: R() * 3 });
  };
  const boardWall = (xa, xb, ya, yb) => { // vertical boards
    const n = Math.max(1, Math.round((xb - xa) / 0.24));
    for (let i = 0; i < n; i++) {
      const a = xa + (xb - xa) * i / n, b = xa + (xb - xa) * (i + 1) / n;
      // r6: boxS -> the bottom board beside the rear 步柱 is scribed over the 鼓磴 like the post next to it (it ran 12 mm into the drum)
      boxS(B, K.panI, a + 0.0008, ya, -0.011, b - 0.0008, yb, 0.011, { grain: 'y', c: 0.002, col: tint(0.04), uOff: R() * 3, vOff: R() * 3 });
    }
  };
  // west: local x = −zr in [2.95, 4.07]
  B.push(MW);
  fb(inner.frm, 2.93, 0, -0.045, 3.0, 3.05, 0.045, 'y');
  fb(inner.frm, 4.0, 0, -0.045, 4.09, 3.05, 0.045, 'y');
  fb(inner.frm, 3.0, 0, -0.05, 4.0, 0.10, 0.05, 'x');
  fb(inner.frm, 3.0, 0.86, -0.04, 4.0, 0.93, 0.04, 'x');
  fb(inner.frm, 3.0, 2.70, -0.045, 4.0, 2.78, 0.045, 'x');
  fb(inner.frm, 2.93, 2.97, -0.045, 4.09, 3.05, 0.045, 'x');
  boardWall(3.0, 4.0, 0.10, 0.86); boardWall(3.0, 4.0, 0.93, 2.70); boardWall(3.0, 4.0, 2.78, 2.97);
  rearBoardTop(MW, 2.93, 4.09, (lx) => -lx);
  B.pop();
  obst.push([-2.31, 0, -4.10, -2.19, 3.0, -2.93]);
  // east: local x = zr in [−4.07, −2.95]; door zr −4.0 .. −3.05, head 2.3
  B.push(ME);
  fb(inner.frm, -3.05, 0, -0.05, -2.93, 2.38, 0.05, 'y');
  fb(inner.frm, -4.09, 0, -0.05, -4.0, 2.38, 0.05, 'y');
  fb(inner.frm, -4.09, 2.30, -0.05, -2.93, 2.38, 0.05, 'x');      // 门楣
  { const sv = B.shade; B.shade = wornSill(-3.525, 0.55); fb(inner.frm, -4.0, 0, -0.055, -3.05, 0.10, 0.055, 'x', { c: 0.01, seg: 0.04 }); B.shade = sv; }   // 门槛 (r3b: worn)
  // r3: 连楹 (pivot rail) on the study side of the head, its two 门簪 heads on the passage side; 门臼 block below
  fb(inner.frm, -4.05, 2.300, -0.105, -3.0, 2.362, -0.05, 'x', { c: 0.006 });
  for (const zx of [-3.76, -3.29]) menzan(B, inner.frm, zx, 2.34, 0.05, 1, tint(0.02).map((v) => v * 0.95));
  B.box(K.granite, -4.0, 0, -0.13, -3.9, 0.05, -0.055, { c: 0.006, col: [0.86, 0.86, 0.86], grain: 'x' });
  boardWall(-4.09, -2.93, 2.38, 2.97);
  fb(inner.frm, -4.09, 2.97, -0.045, -2.93, 3.05, 0.045, 'x');
  rearBoardTop(ME, -4.09, -2.93, (lx) => lx);
  { // plank door opening into the study, resting against the rear wall
    const w = 0.944, h = 2.194, t = 0.04;
    const M = mul(trans(-3.997, 0.103, -0.045), rotY(86 * D), trans(0, 0, t / 2));
    B.push(M); plankLeaf(B, K, w, h, t, tint(), R, { battensSide: -1, pull: true }); B.pop();
    const bb = aabb(mul(ME.clone(), M), w, h, t); obst.push(bb);
  }
  B.pop();
  obst.push([2.19, 0, -3.05, 2.31, 3.0, -2.93], [2.19, 0, -4.10, 2.31, 3.0, -4.0]);
  walk.push([2.19, 0, -4.0, 2.31, 0.10, -3.05]);

  yield;
  PT.push(['pingmen', performance.now()]);
  // ================================================================== 屏门 (zr = −2.8, closed)
  B.shade = innerShade;
  const sz0 = -2.85, sz1 = -2.75;
  fb(inner.frm, -2.13, 0, sz0, -2.05, 3.62, sz1, 'y');
  fb(inner.frm, 2.05, 0, sz0, 2.13, 3.62, sz1, 'y');
  fb(inner.frm, -2.05, 0, -2.86, 2.05, 0.10, -2.74, 'x', { c: 0.01 });
  fb(inner.frm, -2.05, 3.0, sz0, 2.05, 3.10, sz1, 'x');
  fb(inner.frm, -2.05, 3.55, sz0, 2.05, 3.62, sz1, 'x');
  for (const xx of [-0.72, 0.72]) fb(inner.frm, xx - 0.03, 3.10, sz0 + 0.012, xx + 0.03, 3.55, sz1 - 0.012, 'y');
  for (const [xa, xb] of [[-2.05, -0.75], [-0.69, 0.69], [0.75, 2.05]]) {
    B.push(trans(xa + 0.002, 3.102, -2.80));
    buildSash(B, inner, { w: xb - xa - 0.004, h: 0.446, fw: 0.036, t: 0.04, double: true, pattern: transomPat, key: 'trI', field: sashGauze, tint: tint(), rnd: R });
    B.pop();
  }
  {
    const n = 6, pw = 4.10 / n;
    for (let i = 0; i < n; i++) {
      const xa = -2.05 + i * pw + 0.0015, xb = xa + pw - 0.003;
      // 屏门: smooth lacquered flush panels (deeper 栗壳 lacquer than the lattice), battens behind
      const tt = tint(0.015).map((v, i) => v * [0.74, 0.7, 0.66][i]);   // 栗壳 lacquer, warm enough for the dark 翘头案 to read against it
      // r6: boxS -> the end leaves' bottom corners are scribed over the 鼓磴 belly (they ran 7 mm into it)
      boxS(B, K.latI, xa, 0.103, -2.8175, xb, 2.997, -2.7825, { grain: 'y', c: 0.0035, col: tt, uOff: R() * 3, vOff: R() * 3 });
      for (const yy of [0.42, 1.52, 2.62]) B.box(K.panI, xa + 0.05, yy, -2.836, xb - 0.05, yy + 0.065, -2.8175, { grain: 'x', c: 0.004, col: [0.9, 0.9, 0.9], skip: 'pz' });
    }
  }
  obst.push([-2.13, 0, -2.86, 2.13, 3.0, -2.74]);

  yield;
  PT.push(['reardoor', performance.now()]);
  // ================================================================== REAR DOOR (zr −4.2 wall, x −0.6..0.6)
  B.shade = facadeShade([0, 0, -1]);
  const RWI = -4.15, RWO = -4.36;
  fb(rear.frm, -0.60, 0, RWI - 0.10, -0.52, 2.30, RWI, 'y');
  fb(rear.frm, 0.52, 0, RWI - 0.10, 0.60, 2.30, RWI, 'y');
  fb(rear.frm, -0.52, 2.22, RWI - 0.10, 0.52, 2.30, RWI, 'x');
  { const sv = B.shade; B.shade = wornSill(0, 0.5); fb(rear.frm, -0.52, 0, RWI - 0.10, 0.52, 0.11, RWI + 0.002, 'x', { c: 0.01, seg: 0.04 }); B.shade = sv; }  // 门槛 (r3b: worn)
  // r3: 抱框 with a beaded 线脚 on the outer arris; two 门簪 on the 中槛's outer face (they lock the 连楹 inside);
  // 门枕石 under the threshold ends, proud of the wall face outside (the 门臼 sockets are their inner ends)
  for (const sx of [-1, 1]) {
    B.rod(rear.frm, [sx * 0.523, 0.11, RWI - 0.101], [sx * 0.523, 2.22, RWI - 0.101], 0.0065, { col: tint(0.02), n: 6, caps: true });
    menzan(B, rear.frm, sx * 0.27, 2.262, RWI - 0.10, -1, tint(0.02).map((v) => v * 0.95));
    B.slabV = R();
    B.slab(K.granite, sx > 0 ? 0.455 : -0.60, -0.004, RWO - 0.04, sx > 0 ? 0.60 : -0.455, 0.135, RWI - 0.099,
      { c: 0.01, nx: 7, nz: 10, chip: { seed: 300 + sx, amt: 0.7 }, col: [0.9, 0.9, 0.89], grain: 'z', uOff: R() * 3, vOff: R() * 3 });
    B.slabV = 0.5;
    { // r3 s4: 门枕石 front face carved: raised 线脚 border + a round 如意 boss, so it reads as dressed stone, not a block
      const x0 = sx > 0 ? 0.455 : -0.60, x1 = sx > 0 ? 0.60 : -0.455, zf = RWO - 0.04, e = 0.019, b = 0.011, p = 0.0055;
      const gc = { c: 0.002, col: [0.93, 0.93, 0.92], grain: 'x' };
      B.box(K.granite, x0 + e, 0.104, zf - p, x1 - e, 0.104 + b, zf + 0.002, gc);
      B.box(K.granite, x0 + e, 0.018, zf - p, x1 - e, 0.018 + b, zf + 0.002, gc);
      B.box(K.granite, x0 + e, 0.018, zf - p, x0 + e + b, 0.104 + b, zf + 0.002, gc);
      B.box(K.granite, x1 - e - b, 0.018, zf - p, x1 - e, 0.104 + b, zf + 0.002, gc);
      B.rod(K.granite, [(x0 + x1) / 2, 0.067, zf + 0.002], [(x0 + x1) / 2, 0.067, zf - 0.006], 0.021, { col: [0.9, 0.9, 0.89], n: 12, caps: true });
      B.rod(K.granite, [(x0 + x1) / 2, 0.067, zf - 0.006], [(x0 + x1) / 2, 0.067, zf - 0.009], 0.011, { col: [0.86, 0.86, 0.85], n: 10, caps: true });
    }
    obst.push([sx > 0 ? 0.455 : -0.60, 0, RWO - 0.04, sx > 0 ? 0.60 : -0.455, 0.135, RWI - 0.099]);
  }
  B.box(K.granite, -0.60, -0.05, RWO - 0.002, 0.60, 0.003, RWI - 0.10, { c: 0.008, grain: 'x', col: [0.95, 0.95, 0.95], skip: 'ny' });
  walk.push([-0.52, 0, RWI - 0.10, 0.52, 0.11, RWI], [-0.60, -0.05, RWO, 0.60, 0.003, RWI - 0.10]);
  {
    // both 板门 leaves are folded back almost flat against the inner face of the rear wall (east ~165°,
    // west ~171°): the full 1.04 m opening is clear and the narrow 后廊 stays free to walk along
    const w = 0.517, h = 2.104, t = 0.045, zc = RWI + t / 2;
    // local frame: x 0..w from the hinge (jamb) to the meeting edge; local +z = outside (rear yard)
    const MEl = mul(trans(0.5185, 0.113, zc), rotY(Math.PI), trans(0, 0, -t / 2), rotY(165 * D), trans(0, 0, t / 2));
    B.push(MEl); plankLeaf(B, rearOpen, w, h, t, tint(), R, { battensSide: -1, ring: true, ringAt: w - 0.07, weather: true }); pivots(B, K.metal, w, h, t, 'L', -1); B.pop();
    obst.push(aabb(MEl, w, h, t));
    const MWl = mul(trans(-0.5185, 0.113, zc), rotY(Math.PI), trans(0, 0, -t / 2), rotY(-171 * D), trans(-w, 0, t / 2));
    B.push(MWl); plankLeaf(B, rearOpen, w, h, t, tint(), R, { battensSide: -1, ring: true, ringAt: 0.07, weather: true }); pivots(B, K.metal, w, h, t, 'R', -1); B.pop();
    obst.push(aabb(MWl, w, h, t));
    // 门臼 pivot blocks (stone) inside the sill at both jambs + 连楹 above
    for (const sx of [-1, 1]) B.box(K.granite, sx * 0.5185 - 0.045, 0, RWI + 0.002, sx * 0.5185 + 0.045, 0.06, RWI + 0.075, { c: 0.006, col: [0.86, 0.86, 0.86], grain: 'x' });
    fb(rear.frm, -0.60, 2.225, RWI + 0.002, 0.60, 2.29, RWI + 0.07, 'x', { c: 0.006 });
  }

  yield;
  PT.push(['rearwin', performance.now()]);
  // ================================================================== REAR WINDOWS 和合窗 (study one propped open)
  const iceSeeds = [11, 23, 37, 41, 53, 67];
  for (const c of [-4.05, 4.05]) {
    const isStudy = c > 0;
    const z0 = -4.305, z1 = -4.235, zc = (z0 + z1) / 2;
    const xa = c - 0.75, xb = c + 0.75;
    fb(rear.frm, xa, 0.95, z0, xa + 0.06, 2.35, z1, 'y');
    fb(rear.frm, xb - 0.06, 0.95, z0, xb, 2.35, z1, 'y');
    fb(rear.frm, xa + 0.06, 0.95, z0 - 0.01, xb - 0.06, 1.01, z1, 'x', { c: 0.008 });
    fb(rear.frm, xa + 0.06, 2.29, z0, xb - 0.06, 2.35, z1, 'x');
    fb(rear.frm, c - 0.03, 1.01, z0 + 0.004, c + 0.03, 2.29, z1 - 0.004, 'y');
    for (const [ya, yb] of [[1.36, 1.40], [1.90, 1.94]]) {
      fb(rear.frm, xa + 0.06, ya, z0 + 0.004, c - 0.03, yb, z1 - 0.004, 'x');
      fb(rear.frm, c + 0.03, ya, z0 + 0.004, xb - 0.06, yb, z1 - 0.004, 'x');
    }
    B.shade = innerShade;
    fb(K.frmI, xa - 0.05, 0.912, z1, xb + 0.05, 0.95, -4.085, 'x', { c: 0.008 });   // inner 窗台 board
    B.shade = facadeShade([0, 0, -1]);
    const rows = [[1.01, 1.36], [1.40, 1.90], [1.94, 2.29]];
    const cols = [[xa + 0.06, c - 0.03], [c + 0.03, xb - 0.06]];
    let si = 0;
    for (let ri = 0; ri < 3; ri++) for (const [ca, cb] of cols) {
      const [ya, yb] = rows[ri];
      const w = cb - ca - 0.004, h = yb - ya - 0.004, t = 0.034;
      const seed = iceSeeds[si++ % iceSeeds.length] + (isStudy ? 100 : 0);
      const pat = (W, Hh) => LAT.iceCrack(W, Hh, [], { seed, minD: 0.08, w: 0.015 });
      // local frame: +z = outside (hall −z) => rotate 180°, local x=0 at the east edge
      let M = mul(trans(cb - 0.002, ya + 0.002, zc), rotY(Math.PI));
      const open = isStudy && ri === 1;
      if (open) M = mul(M, trans(0, h, t / 2), rotX(-36 * D), trans(0, -h, -t / 2));
      B.push(M);
      buildSash(B, rear, { w, h, fw: 0.032, t, pattern: pat, key: `hh${seed}`, field: A.paperField, tint: tint(), rnd: R, latZ: [-0.003, 0.012] });
      B.pop();
      if (open) { // 撑杆 prop stick from the rail to the sash's bottom rail
        const p = new THREE.Vector3(w * 0.5, 0.02, t / 2).applyMatrix4(M);
        B.rod(K.frmE, [ (ca + cb) / 2, 1.40 + 0.002, z0 - 0.004 ], [p.x, p.y, p.z - 0.006], 0.008, { col: tint(), caps: true });
      }
    }
    obst.push([xa, 0.95, z0 - 0.02, xb, 2.35, z1]);
  }

  yield;
  PT.push(['gualuo', performance.now()]);
  // ================================================================== 挂落 (porch, under the eave 枋 at zr 4.2)
  B.shade = facadeShade([0, 0, 1]);
  for (const [a, b] of [[-2.12, 2.12], [2.38, 5.72], [-5.72, -2.38]]) buildGualuo(B, ext, a, b, 4.2, R, tint);
  B.shade = null;

  B.edgeK = edgeK0;
  PT.push(['end', performance.now()]);
  const prof = {}; for (let i = 0; i < PT.length - 1; i++) prof[PT[i][0]] = Math.round(PT[i + 1][1] - PT[i][1]);
  return { obst, walk, prof };
}


/** 摇梗 pivots: the hinge stile's iron-shod pins into the 连楹 above and the 门臼 / sill below (leaf frame). */
function pivots(B, metal, w, h, t, side, open, inset = 0.014) {
  const x = side === 'R' ? w - inset : inset, z = open < 0 ? -t / 2 + 0.008 : 0;
  const col = [0.62, 0.6, 0.58];
  B.rod(metal, [x, h - 0.012, z], [x, h + 0.024, z], 0.0085, { col, n: 8, caps: true });
  B.rod(metal, [x, h - 0.004, z], [x, h + 0.002, z], 0.0125, { col, n: 8, caps: true });   // iron collar
  B.rod(metal, [x, 0.012, z], [x, -0.02, z], 0.0085, { col, n: 8, caps: true });
  B.rod(metal, [x, 0.004, z], [x, -0.002, z], 0.0125, { col, n: 8, caps: true });
}
/** 铜拉手: round brass back-plate + ring pull on both faces at leaf-local (x, y). */
function pulls(B, brass, x, y, t) {
  for (const sd of [1, -1]) {
    const z0 = sd * t / 2;
    B.rod(brass, [x, y, z0], [x, y, z0 + sd * 0.003], 0.021, { col: [1, 1, 1], caps: true, n: 12 });
    B.rod(brass, [x, y, z0 + sd * 0.003], [x, y, z0 + sd * 0.009], 0.0055, { col: [1, 1, 1], caps: true, n: 8 });
    B.push(new THREE.Matrix4().makeTranslation(x, y - 0.018, z0 + sd * 0.011));
    B.geom(brass, ringGeo(), [0.95, 0.95, 0.95]);
    B.pop();
  }
}
let _ring = null;
const ringGeo = () => (_ring ||= new THREE.TorusGeometry(0.018, 0.0028, 6, 16));

/** 板门 leaf: vertical boards, 穿带 battens on one side, optional iron ring (门环) on the other. */
function plankLeaf(B, K, w, h, t, tint, R, o = {}) {
  const lat = K.pan || K.panI;
  const n = 4;
  const s = o.battensSide ?? -1;
  // r3: 竖拼 boards read as separate boards at 1 m: V-jointed (larger arris, darker in the joint), each a little
  // proud / shrunk / twisted (warp); o.weather bleaches the exterior face (UV-grey, lighter) with a damp, darker foot
  const prevShade = B.shade;
  if (o.weather) {
    const ext = new THREE.Vector3(0, 0, -s).applyMatrix3(B.N).normalize();
    B.shade = (pp, nn, c) => {
      const c0 = prevShade ? prevShade(pp, nn, c) : c;
      if (nn.x * ext.x + nn.y * ext.y + nn.z * ext.z < 0.6) return c0;
      const foot = 1 - THREE.MathUtils.smoothstep(pp.y, 0.05, 0.35);
      const l = (c0[0] + c0[1] + c0[2]) / 3, g = 0.3;
      return [(c0[0] * (1 - g) + l * g) * 1.12 * (1 - 0.22 * foot), (c0[1] * (1 - g) + l * g) * 1.1 * (1 - 0.2 * foot), (c0[2] * (1 - g) + l * g) * 1.1 * (1 - 0.18 * foot)];
    };
  }
  for (let i = 0; i < n; i++) {
    const a = (w * i) / n, b = (w * (i + 1)) / n;
    const k = 0.9 + R() * 0.15;
    const dz = (R() - 0.5) * 0.003, tw = (R() - 0.5) * 0.008;
    const cx = (a + b) / 2;
    B.push(new THREE.Matrix4().makeTranslation(cx, 0, dz).multiply(new THREE.Matrix4().makeRotationY(tw)).multiply(new THREE.Matrix4().makeTranslation(-cx, 0, 0)));
    B.box(lat, a + 0.0012, 0, -t / 2, b - 0.0012, h - (R() < 0.5 ? R() * 0.002 : 0), t / 2, { grain: 'y', c: 0.0042, edgeK: 0.82, col: [tint[0] * k, tint[1] * k, tint[2] * k], uOff: R() * 3, vOff: R() * 3 });
    B.pop();
  }
  for (const yy of [0.22, h * 0.5, h - 0.3]) B.box(lat, 0.035, yy, s * t / 2, w - 0.035, yy + 0.075, s * (t / 2 + 0.022), { grain: 'x', c: 0.004, col: [tint[0] * 0.9, tint[1] * 0.9, tint[2] * 0.9] });
  const metal = K.metal;
  if (o.ring && metal) {
    const x = o.ringAt ?? w * 0.85, y = 1.05;
    const zf = -s * t / 2;
    B.push(new THREE.Matrix4().makeTranslation(x, y, zf));
    // 铺首 escutcheon (octagonal plate) + ring
    const plate = []; for (let i = 0; i < 8; i++) { const a = (i / 8) * Math.PI * 2 + Math.PI / 8; plate.push([Math.cos(a) * 0.05, Math.sin(a) * 0.05]); }
    B.prism(metal, [0, 0, 0], [0, 0, -s * 0.006], [1, 0, 0], [0, 1, 0], plate, { capA: true, capB: true, col: [0.9, 0.9, 0.9] });
    const ring = new THREE.TorusGeometry(0.045, 0.006, 6, 18);
    const m = new THREE.Matrix4().makeTranslation(0, -0.04, -s * 0.012).multiply(new THREE.Matrix4().makeRotationX(-s * 0.25));
    B.push(m); B.geom(metal, ring, [0.85, 0.85, 0.85]); B.pop();
    B.pop();
  }
  if (o.pull && metal) {
    B.push(new THREE.Matrix4().makeTranslation(w - 0.09, 1.0, t / 2 + 0.004));
    const ring = new THREE.TorusGeometry(0.03, 0.005, 6, 16);
    B.geom(metal, ring, [0.9, 0.9, 0.9]);
    B.pop();
  }
  B.shade = prevShade;
}

/**
 * r3 门簪: a peg through the 中槛 that locks the 连楹 behind it; its hexagonal head projects on the other face
 * (len along dir = +1 / -1 z) with a carved rosette face (inset hexagon + four petals + boss). Hall-local / frame coords.
 */
function menzan(B, Kb, x, y, zFace, dir, col) {
  const hex = (r, rot = Math.PI / 6) => { const p = []; for (let i = 0; i < 6; i++) { const a = rot + (i / 6) * Math.PI * 2; p.push([Math.cos(a) * r, Math.sin(a) * r]); } return p; };
  const L = 0.075, R0 = 0.038;
  const zA = zFace, zB = zFace + dir * L;
  B.prism(Kb, [x, y, zA], [x, y, zB], [1, 0, 0], [0, 1, 0], hex(R0), { capA: false, capB: true, col, edgeK: 1.0 });
  B.prism(Kb, [x, y, zB], [x, y, zB + dir * 0.006], [1, 0, 0], [0, 1, 0], hex(R0 * 0.8), { capA: false, capB: true, col: col.map((v) => v * 0.92), edgeK: 1.05 });
  for (let k = 0; k < 4; k++) {
    const a = Math.PI / 4 + (k * Math.PI) / 2, px = x + Math.cos(a) * 0.016, py = y + Math.sin(a) * 0.016;
    B.rod(Kb, [px, py, zB + dir * 0.006], [px, py, zB + dir * 0.011], 0.0085, { col: col.map((v) => v * 1.05), n: 6, caps: true });
  }
  B.rod(Kb, [x, y, zB + dir * 0.006], [x, y, zB + dir * 0.014], 0.007, { col: col.map((v) => v * 0.85), n: 8, caps: true });
}

/** 落地罩 in the east partition local frame: x = zr, opening x 0.10..2.30, head 2.40; frame x −0.20..2.59. */
function buildLuodizhao(B, K, KK, R, tint) {
  const lat = K.lat, frm = K.frm;
  const x0 = -0.20, x1 = 2.59, oa = 0.10, ob = 2.30, oh = 2.40, top = 2.70, base = 0.16;
  const zf = 0.026, FW = 0.042;
  const t = tint(0.025);
  const c = 0.004;
  // outer frame of the 罩 (inside the 槛框)
  B.box(lat, x0, base, -zf, x0 + FW, top, zf, { grain: 'y', c, col: t });
  B.box(lat, x1 - FW, base, -zf, x1, top, zf, { grain: 'y', c, col: t });
  B.box(lat, x0 + FW, top - FW, -zf, x1 - FW, top, zf, { grain: 'x', c, col: t, skip: 'nx,px' });
  // leg bottom rails
  B.box(lat, x0 + FW, base, -zf, oa, base + FW, zf, { grain: 'x', c, col: t, skip: 'nx,px' });
  B.box(lat, ob, base, -zf, x1 - FW, base + FW, zf, { grain: 'x', c, col: t, skip: 'nx,px' });
  // opening border (仔边) with rounded upper corners
  const rc = 0.16, bw = 0.034;
  const outline = [[oa, base + FW]];
  outline.push([oa, oh - rc]);
  for (let i = 1; i <= 8; i++) { const a = Math.PI - (i / 8) * (Math.PI / 2); outline.push([oa + rc + Math.cos(a) * rc, oh - rc + Math.sin(a) * rc]); }
  outline.push([ob - rc, oh]);
  for (let i = 1; i <= 8; i++) { const a = Math.PI / 2 - (i / 8) * (Math.PI / 2); outline.push([ob - rc + Math.cos(a) * rc, oh - rc + Math.sin(a) * rc]); }
  outline.push([ob, base + FW]);
  // offset outward by bw/2 (into the solid band) and draw as bars
  const off = (p, q, s) => { const dx = q[0] - p[0], dy = q[1] - p[1], L = Math.hypot(dx, dy); return [-dy / L * s, dx / L * s]; };
  for (let i = 0; i < outline.length - 1; i++) {
    const p = outline[i], q = outline[i + 1];
    const o = off(p, q, bw / 2); // shift the border into the solid band
    B.bar(lat, p[0] + o[0], p[1] + o[1], q[0] + o[0], q[1] + o[1], bw, -zf + 0.002, zf - 0.002, { c: 0.004, ext: i > 0 && i < outline.length - 2 ? 0.006 : 0, col: t, edgeK: 1.12 });
  }
  // ice-crack openwork in the band
  const W = x1 - x0 - 2 * FW, Hh = top - FW - (base + FW);
  const ox = x0 + FW, oy = base + FW;
  const holes = [[oa - bw + 0.006 - ox, -0.1, ob + bw - 0.006 - ox, oh + bw - 0.006 - oy]];
  const pat = LAT.iceCrack(W, Hh, holes, { seed: 1717, minD: 0.105, w: 0.017 });
  for (const b of pat.bars) {
    const inset = b.h ? 0.0018 : 0;
    B.bar(lat, ox + b.x0, oy + b.y0, ox + b.x1, oy + b.y1, b.w, -0.017 + inset, 0.017 - inset, { c: 0.0025, ext: 0.004, col: [t[0] * 1.02, t[1] * 1.02, t[2] * 1.02], edgeK: 1.14 });
  }
  // carved wooden bases (须弥墩) under both legs
  for (const [a, b] of [[x0 - 0.005, oa + 0.005], [ob - 0.005, x1 + 0.005]]) {
    boxS(B, frm, a - 0.012, 0.0, -0.064, b + 0.012, 0.032, 0.064, { grain: 'x', c: 0.008, col: t });
    boxS(B, frm, a + 0.012, 0.032, -0.05, b - 0.012, 0.118, 0.05, { grain: 'x', c: 0.006, col: t });
    boxS(B, frm, a - 0.004, 0.118, -0.058, b + 0.004, 0.14, 0.058, { grain: 'x', c: 0.006, col: t });
    boxS(B, frm, a, 0.14, -0.052, b, base, 0.052, { grain: 'x', c: 0.005, col: t });
  }
  void KK; void R;
}

/**
 * 挂落: Suzhou 万川 valance hanging from the eave 枋 between columns a..b (x) in the plane z = zc.
 * Top frame + side frames against the columns (running down into the 挂落脚); no bottom rail — the
 * lower edge is the stepped meander itself. Strips 2 cm 看面 x 3 cm deep, frames 3.2 x 4.6 cm.
 */
function buildGualuo(B, K, a, b, zc, R, tint) {
  const lat = K.lat;
  const t = tint(0.03);
  const yTop = 3.05, FT = 0.032, FD = 0.046, BW = 0.02, BD = 0.03;
  const z0 = zc - FD / 2, z1 = zc + FD / 2;
  const W = b - a - 2 * FT;
  const pat = LAT.gualuoWanchuan(W, { w: BW, cell: 0.06, row: 0.048, r1: 6, r2: 5, rf: 10 });
  const yF = yTop - FT;                         // underside of the top frame = field y 0
  const footBot = yF - pat.footDepth - BW / 2;
  B.box(lat, a - 0.004, yF, z0, b + 0.004, yTop, z1, { grain: 'x', c: 0.004, col: t, uOff: R() * 3, vOff: R() * 3 });
  B.box(lat, a, footBot, z0 + 0.002, a + FT, yF, z1 - 0.002, { grain: 'y', c: 0.004, col: t, uOff: R() * 3, vOff: R() * 3, skip: 'py' });
  B.box(lat, b - FT, footBot, z0 + 0.002, b, yF, z1 - 0.002, { grain: 'y', c: 0.004, col: t, uOff: R() * 3, vOff: R() * 3, skip: 'py' });
  const ox = a + FT;
  const lt = [t[0] * 1.02, t[1] * 1.02, t[2] * 1.02];
  for (const bb of pat.bars) {
    const inset = bb.h ? 0.0018 : 0;            // half-lapped: horizontals sit a hair back at crossings
    B.bar(lat, ox + bb.x0, yF - bb.y0, ox + bb.x1, yF - bb.y1, BW, zc - BD / 2 + inset, zc + BD / 2 - inset,
      { c: 0.0028, ext: BW / 2, col: lt, uOff: (bb.x0 * 7.3 + bb.y0 * 3.1) % 1, edgeK: 1.14 });
  }
  // little turned drops (垂珠) under the two 挂落脚
  for (const x of [a + FT + pat.cw, b - FT - pat.cw]) {
    B.rod(lat, [x, footBot + 0.004, zc], [x, footBot - 0.03, zc], 0.011, { col: lt, n: 10, caps: true });
    B.rod(lat, [x, footBot - 0.03, zc], [x, footBot - 0.042, zc], 0.006, { col: lt, n: 8, caps: true });
  }
}
