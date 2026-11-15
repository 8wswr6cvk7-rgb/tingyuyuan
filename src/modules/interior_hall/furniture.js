// interior_hall — Ming furniture at true dimensions with authentic forms:
// 翘头案 everted-flange altar table, 八仙桌 with 束腰/马蹄足/霸王枨, 四出头官帽椅, 圈椅,
// 茶几, 香几 (三弯腿 on 托泥), 花几. Every builder writes into a Builder under one material key,
// in local coords (origin = floor centre of the piece, front = +z), placed by `base` matrix.
import * as THREE from 'three';
import { M, V3, cbox, sweep, rod, loftY, lathe, extrude, miterFrame, mouldFrame, applyWear } from './geom.js';

const lerp = (a, b, t) => a + (b - a) * t;
const sm = (t) => t * t * (3 - 2 * t);
const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const sstep = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };

/** Part adder: geometry is moved into piece-local coords (local), wear is baked there, then placed by base. */
function adder(b, key, base, wear) {
  return (g, local) => { if (local) g.applyMatrix4(local); if (wear) applyWear(g, wear); return b.add(key, g, base.clone()); };
}

// ------------------------------------------------------------------ wear vocabulary  ([albedoOff, warmOff, roughOff])
// polish: hand oils & rubbing — a touch darker, warmer, much glossier. grime: dust/dirt in joints & underneath.
// scuff: feet & footrests — finish worn through (lighter, matte). All in piece-local metres, y up, front = +z.
// r3: polish is LIGHTER + glossier (hands lift the dust film and burnish the arris), not darker.
// r3b: polish warms only slightly (it was turning the rubbed tops orange) and takes roughness down 40% at most.
const W_POLISH = [0.09, 0.12, -0.4], W_GRIME = [-0.5, -0.45, 0.4], W_SCUFF = [0.16, -0.35, 0.45];
// r3b dust: a grey film on the up-facing surfaces nobody touches (stretchers, 托泥, low shelves): lighter, cooler,
// matt. Per-pixel breakup in the shader makes it patchy (thicker in the corners against legs).
const W_DUST = [0.2, -0.65, 0.7];
function mixW(acc, w, k) { if (k > 0) { acc[0] += w[0] * k; acc[1] += w[1] * k; acc[2] += w[2] * k; } return acc; }
/** Feet in floor dirt (a 3-5 cm darker band) + dusty undersides + tone; shared by every piece. */
function baseWear(p, n, tone) {
  const acc = [tone, 0, 0];
  mixW(acc, W_GRIME, 0.95 * (1 - sstep(0.025, 0.055, p.y)));              // floor grime band on the feet
  mixW(acc, W_SCUFF, 0.55 * (1 - sstep(0.0, 0.012, p.y)) * (1 - Math.abs(n.y)));  // scuffed foot edges
  if (n.y < -0.55 && p.y > 0.12) mixW(acc, W_GRIME, 0.5);                  // undersides collect dust, never wiped
  if (n.y > 0.6 && p.y > 0.04 && p.y < 0.3) mixW(acc, W_DUST, 0.4);        // r3b: low up-facing faces: dust film
  return acc;
}
/** Cavity grime: faces turned INTO the piece (inner aprons, inner leg faces, backs of spandrels) below `yMax`
 *  never see a duster. Horizontal normal pointing toward the piece axis. */
function innerGrime(acc, p, n, yMax, k = 0.4) {
  if (p.y > yMax) return acc;
  const r = Math.hypot(p.x, p.z) || 1;
  const inward = -(n.x * p.x + n.z * p.z) / r;
  return mixW(acc, W_GRIME, k * sstep(0.35, 0.8, inward) * (1 - Math.abs(n.y)));
}

// ------------------------------------------------------------------ shared parts
/** 攒边 top: mitred frame + recessed 面心板, top surface at yTop. */
function topBoard(add, W, D, yTop, fw, t) {
  for (const g of miterFrame(W, D, fw, t, 0.0035)) add(g, M(0, yTop, 0));
  const p = cbox(W - 2 * fw + 0.012, t * 0.55, D - 2 * fw + 0.012, 0.001, 'x');
  add(p, M(0, yTop - t * 0.275 - 0.0012, 0));
}
/**
 * r5: one wide 面心 board (grain along x) lying on the z = 0 glue joint, extending to sz * d. Top face = a fine grid whose
 * UVs flow (水波纹: the texture's straight streaks become converging / diverging waves) and are mirrored about the
 * joint (two boards from one flitch, book-matched); the first grid row is 1.5 mm wide and carries a dark hairline
 * (the glue line). A plain slab under it gives the thickness. Top at y = 0. Returns [top, body].
 */
function figuredBoard(w, d, t, sz, o = {}) {
  const u0 = o.u0 ?? 0, v0 = o.v0 ?? 0, nu = 64;
  const rows = [0, 0.0015, 0.0045, 0.009];
  for (let z = 0.024; z < d - 0.004; z += 0.015) rows.push(z);
  rows.push(d);
  const pos = [], uvs = [], wear = [], idx = [];
  for (let j = 0; j < rows.length; j++) for (let i = 0; i <= nu; i++) {
    const x = -w / 2 + (i / nu) * w, z = rows[j];
    pos.push(x, 0, sz * z);
    const v = z * (1 + 0.2 * Math.sin(x * 2.4 + 0.6)) + 0.012 * Math.sin(x * 6.1 + z * 9.0 + 1.3) + 0.005 * Math.sin(x * 13.7 - z * 5.1);
    uvs.push((x + u0) * 0.3, (v + v0) * 1.1);
    wear.push(j === 0 ? -0.4 : 0, 0, j === 0 ? 0.3 : 0);
  }
  for (let j = 0; j < rows.length - 1; j++) for (let i = 0; i < nu; i++) {
    const a = j * (nu + 1) + i, b = a + 1, c = a + nu + 1, e = c + 1;
    if (sz > 0) idx.push(a, c, b, b, c, e); else idx.push(a, b, c, b, e, c);
  }
  const top = new THREE.BufferGeometry();
  top.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  top.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  top.setAttribute('aWear', new THREE.Float32BufferAttribute(wear, 3));
  top.setIndex(idx); top.computeVertexNormals();
  top.userData.uvScaled = true;
  const body = cbox(w, t - 0.001, d, 0.0008, 'x');
  body.translate(0, -0.0006 - (t - 0.001) / 2, sz * d / 2);
  return [top, body];
}
/** 束腰 waist boards (recessed band) between y0..y1, set in by `inset` from the outline W x D. */
function waist(add, W, D, y0, y1, inset) {
  const h = y1 - y0, th = 0.016, w = W - 2 * inset, d = D - 2 * inset;
  add(cbox(w, h, th, 0.002, 'x'), M(0, (y0 + y1) / 2, d / 2 - th / 2));
  add(cbox(w, h, th, 0.002, 'x'), M(0, (y0 + y1) / 2, -d / 2 + th / 2));
  add(cbox(th, h, d - 2 * th, 0.002, 'z'), M(w / 2 - th / 2, (y0 + y1) / 2, 0));
  add(cbox(th, h, d - 2 * th, 0.002, 'z'), M(-w / 2 + th / 2, (y0 + y1) / 2, 0));
}
/** 牙板 apron with a cusped 洼堂肚 lower edge. Shape in x/y, top edge at y=0. */
function apronShape(len, h, hMid, cuspW = 0.05) {
  const s = new THREE.Shape(), L = len / 2;
  s.moveTo(-L, 0); s.lineTo(L, 0); s.lineTo(L, -h);
  s.quadraticCurveTo(L - cuspW * 0.35, -h, L - cuspW * 0.5, -h + (h - hMid) * 0.55);
  s.quadraticCurveTo(L - cuspW * 0.68, -hMid + 0.001, L - cuspW, -hMid);
  s.lineTo(-L + cuspW, -hMid);
  s.quadraticCurveTo(-L + cuspW * 0.68, -hMid + 0.001, -L + cuspW * 0.5, -h + (h - hMid) * 0.55);
  s.quadraticCurveTo(-L + cuspW * 0.35, -h, -L, -h);
  s.closePath();
  return s;
}
/** Four aprons flush with the leg faces. outer = half-extent of outer face; legW = leg size. */
function aprons(add, outer, legW, yTop, h, hMid, th = 0.02, cusp = 0.05) {
  const len = 2 * (outer - legW) + 0.004;
  const sh = apronShape(len, h, hMid, cusp);
  const z = outer - th / 2;
  add(extrude(sh, th, 0.0015, 5), M(0, yTop, z));
  add(extrude(sh, th, 0.0015, 5), M(0, yTop, -z, Math.PI));
  add(extrude(sh, th, 0.0015, 5), M(z, yTop, 0, Math.PI / 2));
  add(extrude(sh, th, 0.0015, 5), M(-z, yTop, 0, -Math.PI / 2));
}
/** Square leg with inward-turned horse-hoof foot (内翻马蹄). (x,z) leg axis, s = section. */
function hoofLeg(add, x, z, yTop, s, hoof = 1) {
  const ix = -Math.sign(x), iz = -Math.sign(z);
  const k = (y, sz, off, n = 5) => ({ y, x: x + ix * off * hoof, z: z + iz * off * hoof, rx: s * sz / 2, rz: s * sz / 2, n });
  const secs = [
    k(0.0, 0.98, 0.0105), k(0.006, 1.03, 0.0112), k(0.02, 1.04, 0.0105), k(0.04, 0.98, 0.0085),
    k(0.062, 0.88, 0.0048), k(0.085, 0.82, 0.0016), k(0.11, 0.83, 0.0), k(yTop * 0.5, 0.9, 0), k(yTop, 0.98, 0),
  ];
  add(loftY(secs, { radial: 14 }));
}
/** Straight-ish tapered round/oval leg for 案 (with splay). */
function caseLeg(add, x0, z0, x1, z1, y0, y1, rx, rz, n = 3) {
  const secs = [];
  for (let i = 0; i <= 6; i++) {
    const t = i / 6, y = lerp(y0, y1, t);
    secs.push({ y, x: lerp(x0, x1, t), z: lerp(z0, z1, t), rx: rx * lerp(1.06, 0.94, t), rz: rz * lerp(1.06, 0.94, t), n });
  }
  add(loftY(secs, { radial: 12 }));
}
/** 罗锅枨 humped stretcher between two points at height y (rises by hump). */
function humped(add, a, b, y, hump, r) {
  const A = V3(a[0], y, a[1]), B = V3(b[0], y, b[1]);
  const mid = A.clone().lerp(B, 0.5); mid.y += hump;
  const q1 = A.clone().lerp(B, 0.18); q1.y += hump * 0.78;
  const q2 = A.clone().lerp(B, 0.82); q2.y += hump * 0.78;
  add(sweep([A, q1, mid, q2, B], { r, n: 3, radial: 8, step: 0.03 }));
}

// ------------------------------------------------------------------ 八仙桌
export function baxianTable(b, key, base, o = {}) {
  const S = 0.95, H = 0.86, t = 0.042, fw = 0.078, legW = 0.06;
  const wear = (p, n) => {
    const acc = baseWear(p, n, o.tone || 0);
    const e = Math.max(Math.abs(p.x), Math.abs(p.z));
    if (p.y > H - 0.004 && n.y > 0.6) {
      mixW(acc, W_POLISH, 0.12 + 0.6 * sstep(0.30, 0.465, e));                      // sleeves & hands rub the rim (field stays satin)
    }
    if (p.y > H - t - 0.004 && Math.abs(n.y) < 0.6 && e > S / 2 - 0.012) mixW(acc, W_POLISH, 0.85);  // moulded edge
    // grime in the leg/apron/waist re-entrant corners just under the top
    if (p.y < H - t + 0.004 && p.y > H - t - 0.11) mixW(acc, W_GRIME, 0.55 * sstep(0.36, 0.44, e) * (1 - sstep(0.0, 0.03, Math.abs(Math.abs(p.x) - Math.abs(p.z)))));
    innerGrime(acc, p, n, H - t, 0.45);                                           // inside the aprons / legs
    return acc;
  };
  const add = adder(b, key, base, wear);
  // r5 (arch#11): Ming 攒边打槽装板 top. The mitred frame has a 冰盘沿 edge (flat top, a short vertical band, then a cove
  // curving in toward a small 压边线 bead at the bottom) and is a touch darker / warmer than the field, its grain running
  // round the frame. The 面心 is TWO wide boards (~40 cm), book-matched (figure mirrored about a hairline glue joint),
  // grain across the table — not 7-8 strips.
  const frameAdd = adder(b, key, base, (p, n) => { const a = wear(p, n); a[0] -= 0.06; a[1] += 0.12; return a; });
  const ice = [[fw, -t], [0.0145, -t], [0.0122, -t + 0.0016], [0.0108, -t + 0.0042], [0.0116, -t + 0.0068], [0.0098, -t + 0.0086],
    [0.0082, -t + 0.012], [0.0058, -t + 0.017], [0.0035, -t + 0.0215], [0.0015, -t + 0.026], [0.0004, -t + 0.03], [0, -t + 0.033],
    [0, -0.0035], [0.0009, -0.0009], [0.0035, 0], [fw - 0.0015, 0], [fw, -0.0011], [fw, -t + 0.004]];
  for (const g of mouldFrame(S, S, ice, { sharp: [1, 4, 5, 16], arris: [12, 13, 14] })) frameAdd(g, M(0, H, 0));
  {
    const pw = S - 2 * fw + 0.012, half = pw / 2, ph = t * 0.55;
    for (const sz of [-1, 1]) {
      for (const g of figuredBoard(pw, half - 0.0002, ph, sz, { u0: 1.37, v0: 0.61 })) add(g, M(0, H - 0.0012, sz * 0.0001));
    }
  }
  const outer = 0.463;
  waist(add, S, S, H - t - 0.028, H - t + 0.002, 0.036);
  aprons(add, outer, legW, H - t - 0.028, 0.068, 0.046, 0.021, 0.06);
  const lx = outer - legW / 2;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) hoofLeg(add, sx * lx, sz * lx, H - t + 0.001, legW);
  // 穿带 under the panel
  for (const x of [-0.17, 0.17]) add(cbox(0.04, 0.03, S - 0.16, 0.004, 'z'), M(x, H - t - 0.012, 0));
  // 霸王枨: S-curved braces from the inner leg corner up to the 穿带
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const p = (r, y) => V3(sx * r, y, sz * r);
    add(sweep([p(0.41, 0.30), p(0.375, 0.34), p(0.31, 0.47), p(0.24, 0.66), p(0.19, 0.765), p(0.172, H - t - 0.026)],
      { r: (tt) => [lerp(0.0135, 0.010, tt), lerp(0.011, 0.0085, tt)], n: 3, radial: 10 }));
  }
  return { min: [-S / 2, 0, -S / 2], max: [S / 2, H, S / 2] };
}

// ------------------------------------------------------------------ 翘头案
export function qiaotouAn(b, key, base, o = {}) {
  const L = 2.6, D = 0.45, H = 0.90, t = 0.058, fw = 0.08;
  const wear = (p, n) => {
    const acc = baseWear(p, n, o.tone || 0);
    // front edge of the top & the flange tips are handled when objects are set down / dusted
    if (p.y > H - t - 0.004 && p.z > D / 2 - 0.03 && n.z > -0.3) mixW(acc, W_POLISH, 0.8);
    if (p.y > H - 0.004 && n.y > 0.6) mixW(acc, W_POLISH, 0.12 + 0.3 * sstep(0.12, 0.21, p.z));   // r5: an altar top is waxed, rarely handled
    if (p.y > H + 0.03) mixW(acc, W_POLISH, 0.5);                                   // flange scrolls: rubbed bright
    // grime where aprons, spandrels and legs meet
    if (p.y < H - t + 0.002 && p.y > H - t - 0.1 && Math.abs(Math.abs(p.x) - 1.0) < 0.07) mixW(acc, W_GRIME, 0.5);
    // the 托子 runners and the low stretcher get kicked and dusty
    if (p.y < 0.05) mixW(acc, W_SCUFF, 0.25);
    innerGrime(acc, p, n, H - t, 0.35);
    return acc;
  };
  const add = adder(b, key, base, wear);
  topBoard(add, L, D, H, fw, t);
  // 翘头 everted flanges
  const fl = new THREE.Shape();
  const fx = 0.175;
  fl.moveTo(0, 0); fl.lineTo(fx, 0); fl.lineTo(fx, 0.055);
  fl.quadraticCurveTo(fx + 0.002, 0.092, fx - 0.024, 0.096);
  fl.quadraticCurveTo(fx - 0.04, 0.097, fx - 0.044, 0.088);
  for (let i = 1; i <= 10; i++) { const u = 1 - i / 10, x = (fx - 0.044) * u; fl.lineTo(x, 0.086 * Math.pow(u, 2.3) + 0.002 * (1 - u)); }
  fl.closePath();
  const fg = () => extrude(fl, D - 0.04, 0.003, 12);
  add(fg(), M(L / 2 - fx, H - 0.004, 0));
  add(fg(), M(-L / 2 + fx, H - 0.004, 0, Math.PI));
  // legs (inset), oval section, splayed outward
  const lx = 1.0, lz = 0.168, ty = 0.036;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) caseLeg(add, sx * (lx + 0.022), sz * (lz + 0.009), sx * lx, sz * lz, ty, H - t + 0.002, 0.029, 0.021, 3.2);
  // 牙条 aprons (夹头榫) front & back with cloud 牙头 at each leg
  const ay = H - t, ah = 0.046, at = 0.018, az = lz + 0.012;
  for (const sz of [-1, 1]) {
    add(cbox(2 * lx + 0.30, ah, at, 0.002, 'x'), M(0, ay - ah / 2, sz * az));
    for (const sx of [-1, 1]) for (const side of [-1, 1]) {
      const s = new THREE.Shape();
      s.moveTo(0, 0); s.lineTo(0.115, 0);
      s.bezierCurveTo(0.118, -0.014, 0.096, -0.026, 0.078, -0.02);
      s.bezierCurveTo(0.06, -0.016, 0.042, -0.032, 0.054, -0.05);
      s.bezierCurveTo(0.064, -0.066, 0.04, -0.09, 0.016, -0.084);
      s.bezierCurveTo(0.008, -0.082, 0.002, -0.086, 0, -0.09);
      s.closePath();
      const g = extrude(s, at * 0.9, 0.0012, 10);
      const rotY = side > 0 ? 0 : Math.PI;
      add(g, M(sx * lx + side * 0.026, ay - ah + 0.002, sz * az, rotY));
    }
  }
  // end frames: two stretchers + pierced 挡板 between, standing on 托子 runners
  for (const sx of [-1, 1]) {
    const x = sx * (lx + 0.012);
    for (const y of [0.64, 0.44]) add(rod([x + sx * 0.002 * (y < 0.5 ? 1 : 0), y, -lz], [x, y, lz], 0.0125, 10, 3));
    const ps = new THREE.Shape(), pw = 2 * lz - 0.03, ph = 0.18;
    ps.moveTo(-pw / 2, -ph / 2); ps.lineTo(pw / 2, -ph / 2); ps.lineTo(pw / 2, ph / 2); ps.lineTo(-pw / 2, ph / 2); ps.closePath();
    for (const [cx, rr] of [[-0.085, 0.045], [0, 0.06], [0.085, 0.045]]) {
      const hole = new THREE.Path(); const n = 32;
      for (let i = 0; i <= n; i++) { const a = (i / n) * Math.PI * 2; const r = rr * (0.82 + 0.18 * Math.cos(4 * a)) * (cx === 0 ? 1 : 0.95); const px = cx + Math.cos(a) * r * 0.8, py = Math.sin(a) * r; i ? hole.lineTo(px, py) : hole.moveTo(px, py); }
      ps.holes.push(hole);
    }
    const pg = extrude(ps, 0.016, 0.0015, 12);
    add(pg, M(x, 0.54, 0, Math.PI / 2));
    // 托子 runner with tapered ends
    const ts = new THREE.Shape(); const tl = 0.44;
    ts.moveTo(-tl / 2, 0); ts.lineTo(-tl / 2 + 0.02, 0.008); ts.lineTo(-tl / 2 + 0.05, 0.008); ts.quadraticCurveTo(0, 0.002, tl / 2 - 0.05, 0.008);
    ts.lineTo(tl / 2 - 0.02, 0.008); ts.lineTo(tl / 2, 0); ts.lineTo(tl / 2, 0.03); ts.quadraticCurveTo(tl / 2, 0.036, tl / 2 - 0.02, 0.036);
    ts.lineTo(-tl / 2 + 0.02, 0.036); ts.quadraticCurveTo(-tl / 2, 0.036, -tl / 2, 0.03); ts.closePath();
    add(extrude(ts, 0.07, 0.003, 6), M(sx * (lx + 0.02), 0, 0, Math.PI / 2));
  }
  return { min: [-L / 2, 0, -D / 2], max: [L / 2, H + 0.09, D / 2] };
}

// ------------------------------------------------------------------ chairs: shared lower frame
function chairBase(add, o) {
  const { W, D, seatH, xL, zF, zB } = o;
  const fw = 0.055, ft = 0.036;
  for (const g of miterFrame(W, D, fw, ft, 0.004)) add(g, M(0, seatH, 0));
  // 藤屉 woven cane seat panel set into the frame
  if (o.cane) {
    // subdivided top so the sitting wear (darker, glossier centre; grimy front edge) has vertices to live on
    const cw = W - 2 * fw + 0.014, cd = D - 2 * fw + 0.014;
    const top = new THREE.PlaneGeometry(cw, cd, 10, 8); top.rotateX(-Math.PI / 2);
    const uv = top.attributes.uv, pp = top.attributes.position;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, pp.getX(i), pp.getZ(i));
    const cw2 = (p) => {
      const u = p.x / (cw / 2), v = p.z / (cd / 2);
      const seat = Math.exp(-(u * u * 1.6 + (v - 0.15) * (v - 0.15) * 2.2));
      return [-0.22 * seat - 0.18 * sstep(0.6, 1.0, v) + (o.tone || 0), 0.3 * seat, -0.35 * seat];
    };
    o.cane(applyWear(top, cw2), M(0, seatH - 0.003, 0));
    o.cane(cbox(cw, 0.004, cd, 0.0015, 'x', 1, [0, 0]), M(0, seatH - 0.0075, 0));
  }
  // legs with splay; front legs continue up to the arm (o.frontTop), rear up as back posts (o.rear)
  for (const sx of [-1, 1]) {
    const f = o.frontLeg(sx); add(sweep(f.pts, { r: f.r, up: V3(0, 0, 1), radial: 9, step: 0.045 }));
    const r = o.rearLeg(sx); add(sweep(r.pts, { r: r.r, up: V3(0, 0, 1), radial: 9, step: 0.045 }));
  }
  // 券口 arched front apron under the seat
  const iw = 2 * (xL - 0.017), Hq = 0.17, side = 0.022;
  const right = [];
  const bez = (p0, p1, p2, p3, n) => { const c = new THREE.CubicBezierCurve(new THREE.Vector2(...p0), new THREE.Vector2(...p1), new THREE.Vector2(...p2), new THREE.Vector2(...p3)); return c.getPoints(n); };
  const L = iw / 2;
  right.push(...bez([L - side, -Hq], [L - side, -Hq * 0.6], [L - side, -Hq * 0.42], [L - side - 0.012, -Hq * 0.36], 8));
  right.push(...bez([L - side - 0.012, -Hq * 0.36], [L - side - 0.03, -Hq * 0.28], [L - side - 0.05, -Hq * 0.38], [L - side - 0.068, -Hq * 0.3], 8).slice(1));
  right.push(...bez([L - side - 0.068, -Hq * 0.3], [L * 0.5, -Hq * 0.2], [L * 0.3, -Hq * 0.3], [0.03, -Hq * 0.25], 10).slice(1));
  right.push(...bez([0.03, -Hq * 0.25], [0.014, -Hq * 0.23], [0.006, -Hq * 0.2], [0, -Hq * 0.16], 5).slice(1));
  const qs = new THREE.Shape();
  qs.moveTo(-L, 0); qs.lineTo(L, 0); qs.lineTo(L, -Hq);
  for (const p of right) qs.lineTo(p.x, p.y);
  for (let i = right.length - 2; i >= 0; i--) qs.lineTo(-right[i].x, right[i].y);
  qs.lineTo(-L, -Hq); qs.closePath();
  add(extrude(qs, 0.016, 0.0015, 4), M(0, seatH - ft + 0.001, zF));
  // straight 牙条 at sides and back
  for (const sx of [-1, 1]) add(cbox(0.014, 0.03, (zF - zB) - 0.034, 0.002, 'z'), M(sx * xL, seatH - ft - 0.014, 0));
  add(cbox(iw, 0.03, 0.014, 0.002, 'x'), M(0, seatH - ft - 0.014, zB));
  // 步步高赶枨 stretchers: front footrest lowest, sides higher, back highest
  const legAt = (y) => xL + 0.012 * (1 - y / seatH);
  add(cbox(2 * legAt(0.075) + 0.004, 0.022, 0.034, 0.004, 'x'), M(0, 0.075, zF + 0.012 * (1 - 0.075 / seatH)));
  add(cbox(2 * legAt(0.05) - 0.03, 0.02, 0.012, 0.002, 'x'), M(0, 0.052, zF + 0.010));
  for (const sx of [-1, 1]) {
    const x = sx * legAt(0.15);
    add(rod([x, 0.15, zB - 0.009], [x, 0.15, zF + 0.009], 0.0115, 10));
  }
  add(rod([-legAt(0.21), 0.21, zB - 0.007], [legAt(0.21), 0.21, zB - 0.007], 0.0115, 10));
}

function splat(add, pts, w0, w1, th = 0.0085, medallionY = null) {
  const curve = new THREE.CatmullRomCurve3(pts, false, 'centripetal');
  add(sweep(curve, { r: (t) => [th, lerp(w0, w1, sm(t))], n: 8, up: V3(0, 0, 1), radial: 12, step: 0.04 }));
  if (medallionY !== null) {
    // find the point at the medallion height
    let best = 0, bd = 1e9;
    for (let i = 0; i <= 200; i++) { const p = curve.getPointAt(i / 200); const d = Math.abs(p.y - medallionY); if (d < bd) { bd = d; best = i / 200; } }
    const P = curve.getPointAt(best), T = curve.getTangentAt(best);
    const N = new THREE.Vector3().crossVectors(new THREE.Vector3(1, 0, 0), T).normalize(); // front normal (+z-ish)
    if (N.z < 0) N.negate();
    const q = new THREE.Quaternion().setFromUnitVectors(V3(0, 0, 1), N);
    const m = new THREE.Matrix4().compose(P.clone().addScaledVector(N, th * 0.8), q, V3(1, 1, 1));
    const ring = new THREE.TorusGeometry(0.036, 0.0032, 5, 28);
    add(ring, m.clone());
    // carved 团螭 relief: lobed rosette slightly proud of the splat
    const s = new THREE.Shape(); const n = 40;
    for (let i = 0; i <= n; i++) { const a = (i / n) * Math.PI * 2; const r = 0.026 * (0.84 + 0.16 * Math.cos(5 * a)); const x = Math.cos(a) * r, y = Math.sin(a) * r; i ? s.lineTo(x, y) : s.moveTo(x, y); }
    const hole = new THREE.Path(); for (let i = 0; i <= 16; i++) { const a = (i / 16) * Math.PI * 2; const x = Math.cos(a) * 0.008, y = Math.sin(a) * 0.008; i ? hole.lineTo(x, y) : hole.moveTo(x, y); }
    s.holes.push(hole);
    add(extrude(s, 0.004, 0.0012, 4), m.clone());
  }
}

// ------------------------------------------------------------------ 四出头官帽椅
/** Wear shared by both chair types: seat-front rail, footrest, joints under the seat, the splat where backs rest. */
function chairWear(p, n, c) {
  const acc = baseWear(p, n, c.tone || 0);
  const { seatH, xL, zF } = c;
  // front seat rail: thighs polish its top & front edge
  if (Math.abs(p.y - seatH) < 0.03 && p.z > zF - 0.045 && n.y > -0.2) mixW(acc, W_POLISH, 0.7);
  // footrest 踏脚枨: worn matte by shoes (top face), dirty underneath
  if (p.y < 0.095 && p.z > zF - 0.03) mixW(acc, n.y > 0.3 ? W_SCUFF : W_GRIME, n.y > 0.3 ? 0.9 : 0.4);
  // r3b: heels kick the front face of the footrest and the fronts of the feet; shins and shoes rub the outer faces
  // of the side stretchers; the stretcher tops (never wiped) carry dust
  if (p.y < 0.11 && p.z > zF - 0.03 && n.z > 0.5) mixW(acc, W_SCUFF, 2.2);
  if (p.y < 0.13 && n.z > 0.4 && p.z > zF - 0.05) mixW(acc, W_SCUFF, 0.9);
  const onSt = Math.abs(p.y - 0.15) < 0.022 || Math.abs(p.y - 0.21) < 0.022;
  if (onSt && n.y > 0.4) mixW(acc, W_DUST, 1.1);
  if (onSt && n.x * Math.sign(p.x || 1) > 0.5) mixW(acc, W_SCUFF, 0.8);
  // joints of legs with seat frame & aprons: dark grime in the re-entrant corners
  if (p.y < seatH - 0.03 && p.y > seatH - 0.075 && Math.abs(Math.abs(p.x) - xL) < 0.035) mixW(acc, W_GRIME, 0.5);
  if (Math.abs(p.y - 0.15) < 0.02 || Math.abs(p.y - 0.21) < 0.02) if (Math.abs(Math.abs(p.x) - xL) < 0.03) mixW(acc, W_GRIME, 0.35);
  // splat: polished where the sitter's back rests
  if (Math.abs(p.x) < 0.05 && p.y > 0.7 && p.y < 0.98 && n.z > 0.3) mixW(acc, W_POLISH, 0.45);
  innerGrime(acc, p, n, seatH - 0.02, 0.4);                                     // inside the seat aprons / legs
  if (p.y > 0.6 && n.y < -0.5) mixW(acc, W_GRIME, 0.35);                         // under the arms / rail: dust film
  return acc;
}

export function guanmaoyi(b, key, base, o = {}) {
  const W = 0.585, D = 0.47, seatH = 0.50, xL = 0.2675, zF = 0.21, zB = -0.21;
  const armF = 0.665;
  const wear = (p, n) => {
    const acc = chairWear(p, n, { seatH, xL, zF, tone: o.tone });
    // arms: palms rest on the front third, fingers wrap the protruding ends (出头)
    if (p.y > 0.645 && p.y < 0.75 && Math.abs(p.x) > 0.24) mixW(acc, W_POLISH, 0.35 + 0.65 * sstep(-0.05, zF + 0.02, p.z));
    // crest-rail ends (hands pulling the chair) and the middle (head)
    if (p.y > 1.07) mixW(acc, W_POLISH, Math.abs(p.x) > 0.26 ? 0.9 : Math.abs(p.x) < 0.1 && n.z > 0 ? 0.35 : 0.1);
    return acc;
  };
  const add = adder(b, key, base, wear);
  chairBase(add, {
    W, D, seatH, xL, zF, zB, tone: o.tone, cane: adder(b, 'cane', base),
    frontLeg: (sx) => ({
      pts: [V3(sx * (xL + 0.012), 0, zF + 0.012), V3(sx * (xL + 0.005), 0.25, zF + 0.005), V3(sx * xL, seatH - 0.01, zF),
        V3(sx * (xL - 0.002), 0.585, zF + 0.004), V3(sx * (xL - 0.004), armF, zF - 0.002)],
      r: (t) => lerp(0.0195, 0.0152, t),
    }),
    rearLeg: (sx) => ({
      pts: [V3(sx * (xL + 0.012), 0, zB - 0.012), V3(sx * (xL + 0.005), 0.25, zB - 0.005), V3(sx * xL, seatH - 0.01, zB),
        V3(sx * (xL - 0.004), 0.62, zB - 0.007), V3(sx * (xL - 0.010), 0.85, zB - 0.034), V3(sx * (xL - 0.014), 1.06, zB - 0.052), V3(sx * (xL - 0.015), 1.10, zB - 0.050)],
      r: (t) => lerp(0.0195, 0.0142, t),
    }),
  });
  // 搭脑 crest rail with protruding, slightly upturned ends
  const yc = 1.103, zt = zB - 0.052;
  const crest = [V3(-0.338, yc + 0.014, zt + 0.014), V3(-0.312, yc + 0.004, zt + 0.004), V3(-0.253, yc, zt), V3(-0.13, yc + 0.017, zt - 0.014),
    V3(0, yc + 0.026, zt - 0.02), V3(0.13, yc + 0.017, zt - 0.014), V3(0.253, yc, zt), V3(0.312, yc + 0.004, zt + 0.004), V3(0.338, yc + 0.014, zt + 0.014)];
  add(sweep(crest, { r: (t) => { const u = Math.abs(t - 0.5) * 2; return [lerp(0.0245, 0.0138, Math.pow(u, 1.3)), lerp(0.0175, 0.0128, u)]; }, n: 2.4, radial: 14, step: 0.024 }));
  // S-curved back splat with carved roundel
  splat(add, [V3(0, seatH - 0.004, zB + 0.004), V3(0, 0.62, zB - 0.022), V3(0, 0.76, zB - 0.025), V3(0, 0.93, zB - 0.046), V3(0, 1.05, zB - 0.064), V3(0, yc + 0.012, zt - 0.014)],
    0.076, 0.088, 0.0085, 0.97);
  // arms: from back post, bowed outward in plan, protruding past the front post
  for (const sx of [-1, 1]) {
    add(sweep([V3(sx * (xL - 0.006), 0.728, zB - 0.012), V3(sx * (xL + 0.012), 0.712, zB + 0.12), V3(sx * (xL + 0.026), 0.695, 0.05),
      V3(sx * (xL + 0.010), 0.674, zF - 0.03), V3(sx * (xL + 0.004), 0.667, zF + 0.03), V3(sx * (xL + 0.028), 0.661, zF + 0.072)],
    { r: (t) => (t > 0.92 ? lerp(0.0138, 0.0158, (t - 0.92) / 0.08) : lerp(0.0148, 0.0138, t)), radial: 10, step: 0.024 }));
    // 联帮棍
    add(sweep([V3(sx * (xL + 0.010), seatH - 0.004, -0.004), V3(sx * (xL + 0.018), 0.59, 0.002), V3(sx * (xL + 0.025), 0.693, 0.016)],
      { r: (t) => lerp(0.0108, 0.0074, t), radial: 10, up: V3(0, 0, 1) }));
  }
  return { min: [-0.34, 0, -0.29], max: [0.34, 1.15, 0.29] };
}

// ------------------------------------------------------------------ 圈椅
export function quanyi(b, key, base, o = {}) {
  const W = 0.60, D = 0.48, seatH = 0.495, xL = 0.275, zF = 0.215, zB = -0.215;
  const wear = (p, n) => {
    const acc = chairWear(p, n, { seatH, xL, zF, tone: o.tone });
    // horseshoe rail: palms on the front hand-grips, forearms along the sides, shoulders at the back
    if (p.y > 0.64) {
      const front = sstep(zF - 0.12, zF + 0.06, p.z), side = Math.abs(p.x) > 0.2 ? 0.45 : 0.25;
      mixW(acc, W_POLISH, Math.min(1, side + 0.7 * front + (p.y > 0.9 && n.y > 0 ? 0.3 : 0)));
    }
    return acc;
  };
  const add = adder(b, key, base, wear);
  // 铜套足: brass sleeves on the four feet (Ming jumu chairs often had them to protect the end grain)
  if (o.brassKey) {
    // r5: floor-line dirt (dark, matt) fading up the sleeve; only the rolled top rim is rubbed bright by shoes and mops
    const br = adder(b, o.brassKey, base, (p) => {
      const dirt = 1 - sstep(0.003, 0.012, p.y), rim = sstep(0.029, 0.034, p.y);
      return [-0.38 * dirt - 0.08 * (1 - rim) + 0.22 * rim, 0, 0.5 * dirt + 0.1 * (1 - rim) - 0.4 * rim];
    });
    for (const [sx, sz] of [[-1, 1], [1, 1], [-1, -1], [1, -1]]) {
      const g = lathe([[0, 0], [0.0204, 0], [0.0212, 0.002], [0.0212, 0.030], [0.0218, 0.031], [0.0218, 0.0345], [0.0203, 0.036], [0, 0.036]], 16, { sharp: [1, 4], metric: true });
      br(g, M(sx * (xL + 0.012), 0, sz > 0 ? zF + 0.012 : zB - 0.012));
    }
  }
  chairBase(add, {
    W, D, seatH, xL, zF, zB, tone: o.tone, cane: adder(b, 'cane', base),
    frontLeg: (sx) => ({
      pts: [V3(sx * (xL + 0.012), 0, zF + 0.012), V3(sx * (xL + 0.005), 0.25, zF + 0.005), V3(sx * xL, seatH - 0.01, zF),
        V3(sx * (xL + 0.001), 0.58, zF + 0.002), V3(sx * (xL + 0.002), 0.664, zF - 0.004)],
      r: (t) => lerp(0.0195, 0.0152, t),
    }),
    rearLeg: (sx) => ({
      pts: [V3(sx * (xL + 0.012), 0, zB - 0.012), V3(sx * (xL + 0.005), 0.25, zB - 0.005), V3(sx * xL, seatH - 0.01, zB),
        V3(sx * (xL - 0.004), 0.62, zB - 0.008), V3(sx * (xL - 0.009), 0.80, zB - 0.03), V3(sx * (xL - 0.013), 0.915, zB - 0.046)],
      r: (t) => lerp(0.0195, 0.0148, t),
    }),
  });
  // 椅圈 horseshoe crest-arm rail: one continuous sweep rising toward the back
  const half = (sx) => [V3(sx * (xL + 0.048), 0.653, zF + 0.086), V3(sx * (xL + 0.022), 0.661, zF + 0.05), V3(sx * (xL + 0.004), 0.668, zF - 0.005),
    V3(sx * (xL + 0.022), 0.69, zF - 0.17), V3(sx * (xL + 0.012), 0.765, zB + 0.11), V3(sx * (xL - 0.010), 0.868, zB - 0.022),
    V3(sx * (xL - 0.05), 0.925, zB - 0.064), V3(sx * 0.15, 0.944, zB - 0.088)];
  const pts = [...half(1), V3(0, 0.949, zB - 0.096), ...half(-1).reverse()];
  add(sweep(pts, {
    r: (t) => { const u = Math.abs(t - 0.5) * 2; const tip = u > 0.93 ? (u - 0.93) / 0.07 : 0; return lerp(0.0172, 0.0146, Math.min(1, u * 1.05)) + tip * 0.002; },
    radial: 9, step: 0.03, n: 2.2,
  }));
  splat(add, [V3(0, seatH - 0.004, zB + 0.004), V3(0, 0.60, zB - 0.02), V3(0, 0.72, zB - 0.026), V3(0, 0.84, zB - 0.05), V3(0, 0.93, zB - 0.08)],
    0.078, 0.086, 0.0085, 0.82);
  // small 角牙 spandrels where the rail meets the back posts
  for (const sx of [-1, 1]) {
    const s = new THREE.Shape(); s.moveTo(0, 0); s.lineTo(0.05, 0); s.quadraticCurveTo(0.012, -0.012, 0, -0.05); s.closePath();
    add(extrude(s, 0.01, 0.001, 6), M(sx * (xL - 0.026), 0.885, zB - 0.052, sx > 0 ? Math.PI : 0, 0, 0));
    add(sweep([V3(sx * (xL + 0.010), seatH - 0.004, 0.02), V3(sx * (xL + 0.018), 0.59, 0.026), V3(sx * (xL + 0.024), 0.685, 0.035)],
      { r: (t) => lerp(0.0108, 0.0074, t), radial: 10, up: V3(0, 0, 1) }));
  }
  return { min: [-0.34, 0, -0.32], max: [0.34, 0.98, 0.31] };
}

// ------------------------------------------------------------------ 茶几
export function teaTable(b, key, base, o = {}) {
  const S = 0.42, H = 0.70, t = 0.032, fw = 0.052, legW = 0.04, outer = 0.205;
  const wear = (p, n) => {
    const acc = baseWear(p, n, o.tone || 0);
    const e = Math.max(Math.abs(p.x), Math.abs(p.z));
    if (p.y > H - 0.004 && n.y > 0.6) mixW(acc, W_POLISH, 0.2 + 0.6 * sstep(0.12, 0.2, e));
    if (p.y > H - t - 0.003 && Math.abs(n.y) < 0.6 && e > S / 2 - 0.01) mixW(acc, W_POLISH, 0.7);
    if (p.y < 0.14 && p.y > 0.1 && n.y > 0.6) mixW(acc, W_GRIME, 0.3);          // dusty lower shelf
    if (p.y < H - t + 0.003 && p.y > H - t - 0.08) mixW(acc, W_GRIME, 0.5 * sstep(0.16, 0.2, e) * (1 - sstep(0.0, 0.025, Math.abs(Math.abs(p.x) - Math.abs(p.z)))));
    innerGrime(acc, p, n, H - t, 0.4);
    return acc;
  };
  const add = adder(b, key, base, wear);
  topBoard(add, S, S, H, fw, t);
  waist(add, S, S, H - t - 0.022, H - t + 0.002, 0.024);
  aprons(add, outer, legW, H - t - 0.022, 0.05, 0.036, 0.016, 0.04);
  const lx = outer - legW / 2;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) hoofLeg(add, sx * lx, sz * lx, H - t + 0.001, legW, 0.75);
  for (const sz of [-1, 1]) humped(add, [-lx, sz * lx], [lx, sz * lx], 0.5, 0.045, 0.0095);
  for (const sx of [-1, 1]) humped(add, [sx * lx, -lx], [sx * lx, lx], 0.5, 0.045, 0.0095);
  // lower shelf on stretchers
  for (const sz of [-1, 1]) add(rod([-lx, 0.11, sz * lx], [lx, 0.11, sz * lx], 0.009, 8));
  for (const sx of [-1, 1]) add(rod([sx * lx, 0.11, -lx], [sx * lx, 0.11, lx], 0.009, 8));
  add(cbox(2 * lx - 0.01, 0.014, 2 * lx - 0.01, 0.002, 'x'), M(0, 0.126, 0));
  return { min: [-S / 2, 0, -S / 2], max: [S / 2, H, S / 2] };
}

// ------------------------------------------------------------------ 香几 (round, 三弯腿, 托泥)
export function xiangJi(b, key, base, o = {}) {
  const add = adder(b, key, base, (p, n) => {
    const acc = baseWear(p, n, o.tone || 0);
    if (p.y > 0.93 && Math.hypot(p.x, p.z) > 0.19) mixW(acc, W_POLISH, 0.7);    // 冰盘沿 edge
    if (p.y > 0.947 && n.y > 0.6) mixW(acc, W_POLISH, 0.3);
    if (p.y > 0.75 && p.y < 0.86 && n.y < 0.2) mixW(acc, W_GRIME, 0.25);       // knees of the cabriole legs under the apron
    return acc;
  });
  const H = 0.95, R0 = 0.215;
  // top with 冰盘沿 edge
  add(lathe([[0, H - 0.036], [R0 - 0.012, H - 0.036], [R0 - 0.004, H - 0.03], [R0, H - 0.018], [R0, H - 0.008], [R0 - 0.004, H - 0.001], [R0 - 0.01, H], [0, H]], 36, { metric: true }));
  // 束腰 + apron ring with bead
  add(lathe([[0.168, H - 0.064], [0.175, H - 0.064], [0.175, H - 0.036], [0.168, H - 0.036]], 28, { metric: true }));
  add(lathe([[0.17, H - 0.122], [0.199, H - 0.122], [0.205, H - 0.115], [0.205, H - 0.07], [0.2, H - 0.064], [0.17, H - 0.064]], 36, { metric: true }));
  // five cabriole legs
  for (let k = 0; k < 5; k++) {
    const a = (k / 5) * Math.PI * 2 + Math.PI / 5;
    const P = (r, y) => V3(Math.sin(a) * r, y, Math.cos(a) * r);
    add(sweep([P(0.178, H - 0.10), P(0.203, H - 0.20), P(0.200, 0.58), P(0.16, 0.38), P(0.138, 0.22), P(0.142, 0.12), P(0.168, 0.075), P(0.19, 0.06), P(0.198, 0.075)],
      { r: (t) => { const k2 = t < 0.15 ? lerp(1.0, 1.35, t / 0.15) : t < 0.6 ? lerp(1.35, 0.85, (t - 0.15) / 0.45) : t < 0.88 ? lerp(0.85, 1.05, (t - 0.6) / 0.28) : lerp(1.05, 0.8, (t - 0.88) / 0.12); return [0.016 * k2, 0.014 * k2]; }, n: 3, radial: 10, step: 0.032, up: V3(Math.cos(a), 0, -Math.sin(a)) }));
  }
  // 托泥 ring + small feet
  add(lathe([[0.168, 0.026], [0.214, 0.026], [0.219, 0.032], [0.219, 0.046], [0.214, 0.052], [0.168, 0.052], [0.163, 0.046], [0.163, 0.032], [0.168, 0.026]], 36, { metric: true }));
  for (let k = 0; k < 5; k++) {
    const a = (k / 5) * Math.PI * 2 + Math.PI / 5;
    add(lathe([[0, 0], [0.014, 0], [0.017, 0.012], [0.014, 0.027], [0, 0.027]], 10), M(Math.sin(a) * 0.19, 0, Math.cos(a) * 0.19));
  }
  return { min: [-0.22, 0, -0.22], max: [0.22, H, 0.22] };
}

// ------------------------------------------------------------------ 花几 (tall square stand on 托泥)
export function huaJi(b, key, base, o = {}) {
  const add = adder(b, key, base, (p, n) => {
    const acc = baseWear(p, n, o.tone || 0);
    if (p.y > 0.985 && Math.max(Math.abs(p.x), Math.abs(p.z)) > 0.16) mixW(acc, W_POLISH, 0.6);
    if (p.y > 0.06 && p.y < 0.09 && n.y > 0.5) mixW(acc, W_GRIME, 0.4);          // dust on the 托泥
    return acc;
  });
  const S = 0.36, H = 1.02, t = 0.03, fw = 0.05, legW = 0.034, outer = 0.175;
  topBoard(add, S, S, H, fw, t);
  waist(add, S, S, H - t - 0.022, H - t + 0.002, 0.022);
  aprons(add, outer, legW, H - t - 0.022, 0.062, 0.044, 0.016, 0.045);
  const lx = outer - legW / 2;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const secs = [];
    const ix = -sx, iz = -sz;
    const k = (y, s2, off) => ({ y, x: sx * lx + ix * off, z: sz * lx + iz * off, rx: legW * s2 / 2, rz: legW * s2 / 2, n: 5 });
    secs.push(k(0.052, 1.0, 0.006), k(0.066, 1.04, 0.0065), k(0.085, 0.95, 0.004), k(0.11, 0.86, 0.001), k(0.14, 0.86, 0), k(H - t + 0.001, 0.98, 0));
    add(loftY(secs, { radial: 14 }));
  }
  for (const sz of [-1, 1]) humped(add, [-lx, sz * lx], [lx, sz * lx], 0.86, 0.04, 0.0085);
  for (const sx of [-1, 1]) humped(add, [sx * lx, -lx], [sx * lx, lx], 0.86, 0.04, 0.0085);
  // 托泥 base frame on little feet
  for (const g of miterFrame(S - 0.006, S - 0.006, 0.046, 0.03, 0.003)) add(g, M(0, 0.052, 0));
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) add(cbox(0.034, 0.024, 0.034, 0.004, 'y'), M(sx * (S / 2 - 0.022), 0.012, sz * (S / 2 - 0.022)));
  return { min: [-S / 2, 0, -S / 2], max: [S / 2, H, S / 2] };
}

/**
 * Seat cushion 坐垫: brocade-covered pad, pillowed (thin at the seams, full in the middle), a shallow sitting
 * dent, piped seams (o.pipeKey) and a little centre tuft. keys: { cover, pipe }.
 */
export function cushion(b, keys, base, w = 0.46, d = 0.38, h = 0.045, o = {}) {
  const add = adder(b, keys.cover, base, (p) => {
    const u = p.x / (w / 2), v = p.z / (d / 2), r = Math.exp(-(u * u * 2.5 + (v - 0.1) * (v - 0.1) * 3));
    // r3: the sat-on centre is abraded: faded (lighter, greyer — the silk floats worn off the brocade), nap crushed;
    // the seam edges, where hands push the cushion straight, a little darker with handling
    const edge = Math.max(Math.abs(u), Math.abs(v)) > 0.9 ? 1 : 0;
    return [(o.tone || 0) + 0.1 * r - 0.08 * edge, -0.3 * r, 0.12 * r];
  });
  // r5 (detail#20): a stuffed cushion, not a printed slab — fuller (crown +55 %), the edge rolls over (exponent 4),
  // the side walls bulge, the seat is COMPRESSED where one sits (a broad dent with the displaced filling raised in a
  // soft ring around it), shallow compression folds run in from the corners, the cover is pulled into the centre tuft,
  // the piping sits on the upper seam where it shows. Each cushion's brocade is offset (o.uvOff): no two repeat alike.
  const hh = h * 1.3;
  const g = new THREE.BoxGeometry(w, hh, d, 30, 3, 26);
  const P = g.attributes.position, uv = g.attributes.uv, N = g.attributes.normal;
  const dent = (o.dent ?? 0.007) * 2.0;
  const [uo, vo] = o.uvOff || [0, 0];
  const sTop = -hh / 2 + hh * 0.36;          // height of the upper seam (where the top panel meets the boxing)
  for (let i = 0; i < P.count; i++) {
    let x = P.getX(i), y = P.getY(i), z = P.getZ(i);
    const nx = N.getX(i), ny = N.getY(i);
    const u = x / (w / 2), v = z / (d / 2);
    const fill = Math.pow(Math.max(0, (1 - Math.pow(Math.abs(u), 3.2)) * (1 - Math.pow(Math.abs(v), 3.2))), 0.62);
    // flat bottom resting on the seat, pillowed top; the seam (mid row) dips toward the bottom at the edges
    const t = (y + hh / 2) / hh;
    const bot = -hh / 2 + 0.16 * hh * (1 - fill), top = -hh / 2 + hh * (0.36 + 0.64 * fill);
    let yy = bot + (top - bot) * t;
    if (t > 0.99) {
      const sit = Math.exp(-(u * u * 1.7 + (v - 0.08) * (v - 0.08) * 2.1));
      const ring = Math.exp(-Math.pow((Math.hypot(u * 1.0, (v - 0.08) * 1.1) - 0.78) / 0.16, 2));
      // compression folds from the corners toward the dent, strongest half-way, gone at the crown and the roll
      const ang = Math.atan2(v, u), rr2 = Math.hypot(u, v);
      const folds = Math.pow(Math.abs(Math.sin(ang * 2)), 6) * Math.sin(rr2 * 15 + ang * 3) * Math.sin(Math.PI * Math.min(1, Math.max(0, (rr2 - 0.45) / 0.55)));
      yy += 0.011 * (1 - u * u) * (1 - v * v) - dent * sit + 0.0035 * ring * fill + 0.0018 * folds * fill;
    }
    // soft bulge of the side walls, fullest just below the upper seam
    const side = Math.min(1, Math.abs(y - (sTop - hh * 0.12)) / (hh * 0.62));
    x *= 1 + 0.03 * (1 - side * side) * Math.abs(u); z *= 1 + 0.03 * (1 - side * side) * Math.abs(v);
    P.setXYZ(i, x, yy, z);
    // metric UVs: top/bottom by plan, sides by perimeter
    if (Math.abs(ny) > 0.5) uv.setXY(i, (x + 0.5 + uo) * 0.6, (z + 0.5 + vo) * 0.6); else uv.setXY(i, ((Math.abs(nx) > 0.5 ? z : x) + uo) * 0.6, (y + vo) * 0.6);
  }
  g.computeVertexNormals();
  g.translate(0, (hh - h) / 2, 0);          // still resting on the seat
  add(g);
  if (keys.pipe) {
    // piping cord along the upper seam, standing just proud of the bulge
    const pts = []; const rr = 0.03, bul = 1 + 0.03 * (1 - 0.0375), hw = w / 2 * bul + 0.002 + rr * 0.3, hd = d / 2 * bul + 0.002 + rr * 0.3;   // on the bulged seam
    for (let k = 0; k <= 72; k++) {
      const a = (k / 72) * Math.PI * 2, c = Math.cos(a), s2 = Math.sin(a);
      const ex = Math.sign(c) * Math.pow(Math.abs(c), 0.18), ez = Math.sign(s2) * Math.pow(Math.abs(s2), 0.18);
      pts.push(V3(ex * (hw - rr * 0.3), sTop + (hh - h) / 2 + 0.0015 * Math.sin(a * 9), ez * (hd - rr * 0.3)));
    }
    const pipe = adder(b, keys.pipe, base), cover = adder(b, keys.cover, base);
    pipe(sweep(new THREE.CatmullRomCurve3(pts, true, 'centripetal'), { r: 0.0036, radial: 8, step: 0.008, caps: false }));
    // centre tuft: a tiny covered button pulled into the top
    const ty = hh / 2 + (hh - h) / 2 + 0.011 - dent * 0.95 - 0.002;
    cover(lathe([[0, 0], [0.008, 0], [0.0095, 0.002], [0.007, 0.0045], [0, 0.005]], 10), M(0, ty - 0.001, 0.08 * d / 2));
  }
}
