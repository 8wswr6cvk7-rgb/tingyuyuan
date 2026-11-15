// 书房 (east bay): 画案 under the front window, 南官帽椅, 书格 pair on the gable wall with 线装书,
// 花几 + 瓶花 under a hanging scroll of rain bamboo, 香几 with censer, 榻 + 炕桌 with tea,
// 琴桌 + 古琴 under the rear window facing the 芭蕉, 画缸 with scrolls.
import * as THREE from 'three';
import { M, rboxMM, cyl, lathe, tube } from './kit.js';
import * as F from './furniture.js';
import * as G from './goods.js';
import { rng, noise } from '../../core/util.js';

const sm = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
/**
 * r3b: a loose sheet of paper lying on a table top (local frame: top surface y = 0), centre (cx, cz), turned `rot`,
 * w (u) x d (v) metres, v toward +z before turning. Past `edgeZ` (a table edge on the -z side) it rolls over a 1 cm
 * radius and hangs down; it never lies quite flat (soft cockling, one corner lifting). uv mapped into `rect`.
 */
function looseSheet(w, d, cx, cz, rot, y0, rect, o = {}) {
  // r5: finer grid (the roll over the edge was coarser than the 1 cm bend), a softer bend radius, and the part past
  // the edge hangs almost plumb (xuan paper is limp) with a soft S-curl and a waving free edge instead of continuing
  // as a stiff 74-degree plane (it read as a sheet cantilevered flat past the desk)
  const nu = 30, nv = 56, pos = [], uv = [], idx = [];
  const c = Math.cos(rot), sn = Math.sin(rot), R = 0.016, aMax = 1.5, seed = o.seed ?? 1;
  for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) {
    const lu = (i / nu - 0.5) * w, lv = (j / nv - 0.5) * d;
    let x = cx + (-lu) * c + lv * sn, z = cz - (-lu) * sn + lv * c;
    let y = y0 + 0.0007 * noise.noise2(x * 13 + seed, z * 11) + 0.0005 * (1 - Math.abs(noise.noise2(x * 31, z * 7 + seed))) ** 2;
    if (o.curl) { const e = sm(0.6, 1, (lu / (w / 2) * o.curl[0] + lv / (d / 2) * o.curl[1]) * 0.5 + 0.5); y += o.curl[2] * e * e; }
    if (o.edgeZ !== undefined && z < o.edgeZ) {
      const sd = o.edgeZ - z, a = Math.min(sd / R, aMax);
      let zz = o.edgeZ - R * Math.sin(a), yy = -R * (1 - Math.cos(a));
      if (sd > R * aMax) {
        // hanging part: plumb, curling back under toward the desk side near its free end, waving along x
        const t = sd - R * aMax, wv = 0.004 * noise.noise2(x * 9 + seed, 1.3) * sm(0.0, 0.05, t);
        const curl = 0.012 * sm(0.03, 0.14, t) * sm(0.03, 0.14, t);
        zz -= t * Math.cos(aMax) - curl + wv; yy -= t * Math.sin(aMax) - 0.25 * curl;
      }
      z = zz; y = y0 + yy;
    }
    pos.push(x, y, z); uv.push(rect[0] + (rect[2] - rect[0]) * i / nu, rect[1] + (rect[3] - rect[1]) * j / nv);
  }
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) { const a = j * (nu + 1) + i, b = a + 1, cc = a + nu + 1, dd = cc + 1; idx.push(a, cc, b, b, cc, dd); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx); g.computeVertexNormals();
  return g;
}


export async function buildStudy(R) {   // r5: async, yields between sections (CONTRACT 11.9)
  const { W, A, at, col } = R;
  const B = R.B;
  const r = rng(101);
  const out = { lamps: [] };

  if (R.yield) await R.yield();
  // ------------------------------------------------------------ 画案 under the front window
  // (shifted east so the 'study' viewpoint at xr 3.4 / zr 1.8 stands clear of it; collision = leg footprint only)
  const deskX = 4.44, deskZ = 2.22, deskH = 0.80, deskL = 1.70, deskD = 0.70;
  if (!R.skip('desk')) F.recessedTable(at(deskX, 0, deskZ, 0.004), W, { L: deskL, D: deskD, H: deskH, mat: W.hhl, wear: (p) => 0.85 * (1 - Math.min(1, Math.max(0, (p.z + deskD / 2) / (deskD * 0.7)))) });
  col(deskX - deskL / 2 + 0.12, deskZ - deskD / 2 + 0.03, deskX + deskL / 2 - 0.12, deskZ + deskD / 2, 0.82);
  out.deskZone = [deskX - 0.05, deskH, deskZ - 0.2, 0.5, 0.9];   // forearm-polished writing zone (hall-local)
  // r3b: where a tea cup stood (twice) and where the washer used to stand; on the 炕桌 pale blooms under the cups
  out.rings = { desk: { y: deskH, list: [[deskX + 0.21, deskZ + 0.24, 0.026, 0.75], [deskX + 0.226, deskZ + 0.252, 0.026, 0.45], [deskX - 0.30, deskZ + 0.22, 0.034, 0.55], [deskX + 0.62, deskZ - 0.03, 0.028, 0.5]] } };
  // 南官帽椅 pulled back from the desk, slightly askew (someone just stood up)
  if (!R.skip('chair')) F.chairNanGuanmao(at(deskX + 0.12, 0, 1.40, 0.09), W);
  col(deskX - 0.18, 1.12, deskX + 0.42, 1.7, 1.0);

  // desk-top still life (coordinates relative to the desk centre; the sitter is on the -Z side) -------------
  const T = (x, z, ry = 0) => at(deskX + x, deskH, deskZ + z, ry);
  // xuan paper with the half-written 聽雨 (columns run toward the window; written right->left for the sitter)
  const pg = new THREE.PlaneGeometry(0.70, 0.42, 28, 16); pg.rotateX(-Math.PI / 2);
  { const p = pg.attributes.position; for (let i = 0; i < p.count; i++) { const x = p.getX(i), z = p.getZ(i); const e = sm(0.62, 1, (x / 0.35 - z / 0.21) * 0.5); p.setY(i, 0.0052 + 0.0010 * Math.sin(x * 9 + 1) * Math.sin(z * 11) + 0.0004 * noise.noise2(x * 17, z * 19) + 0.014 * e * e); } pg.computeVertexNormals(); }
  T(-0.10, -0.045, Math.PI + 0.021).add(pg, W.paperCalli, null, { noCast: true });   // r3b: askew, the far-left corner lifting
  // felt under-mat (毡) beneath the paper, a little askew
  {
    const fg = R.softBox(0.80, 0.0034, 0.50, { r: 0.0016, wrinkle: 0.0004, nx: 40, ny: 2, nz: 26, seed: 31 });
    const p = fg.attributes.position;
    for (let i = 0; i < p.count; i++) {   // r3b: felt is cut by hand and has stretched: the outline wavers, corners round off
      const x = p.getX(i), z = p.getZ(i), ex = sm(0.9, 1, Math.abs(x) / 0.4), ez = sm(0.86, 1, Math.abs(z) / 0.25);
      p.setXYZ(i, x + Math.sign(x) * ex * 0.0035 * noise.noise2(z * 7, 3.1), p.getY(i) + 0.0017, z + Math.sign(z) * ez * 0.0035 * noise.noise2(x * 6, 7.7) - Math.sign(z) * ex * ez * 0.004);
    }
    fg.computeVertexNormals();
    T(-0.10, -0.04, 0.03).add(fg, W.feltCloth, null, { noCast: true });
  }
  G.paperweight(T(-0.10 + 0.333, -0.052, Math.PI / 2 - 0.035).sub(M(0, 0.004, 0)), W, 0.26);
  G.paperweight(T(-0.10 - 0.33, -0.032, Math.PI / 2 + 0.085).sub(M(0, 0.004, 0)), W, 0.26);
  G.inkstone(T(-0.64, 0.04, Math.PI), W);
  G.inkRest(T(-0.50, -0.25, -0.35), W);
  G.waterDropper(T(-0.79, 0.25), W);
  G.brushWasher(T(-0.78, -0.14, 0.3), W);
  G.brushRest(T(-0.64, -0.18, 0), W);
  // brush resting on the 笔山, tip toward the inkstone
  G.brushGeo(B.sub(M(deskX - 0.628, deskH + 0.006, deskZ - 0.365, 0, -Math.PI / 2, 0.125)), W, 0.2, { tuftMat: W.inkWet });   // just put down, still wet
  // ink: spatters and an old blot on the felt, a drip and a ring-stain on the desk by the inkstone
  G.inkBlot(T(0.27, -0.12), W, 0, 0, 0.007, 3, W.inkDry, 0.0042);
  G.inkBlot(T(-0.47, 0.10), W, 0, 0, 0.011, 5, W.inkDry, 0.0042);
  G.inkBlot(T(-0.30, -0.265), W, 0, 0, 0.005, 8, W.inkWet, 0.0043);
  G.inkBlot(T(-0.52, 0.12), W, 0, 0, 0.006, 11, W.inkDry, 0.0003);
  G.inkBlot(T(-0.70, -0.08), W, 0, 0, 0.0035, 13, W.inkDry, 0.0003);
  G.brushRack(T(-0.06, 0.29, 0), W);
  G.brushPot(T(-0.46, 0.28), W, { n: 8 });
  G.wristRest(T(0.08, -0.25, 0.04).sub(M(0, 0.006, 0)), W);
  // open book at the left hand, its cased set and two loose volumes behind, the oil lamp at the front-left corner
  // r3b writing traces: two practice sheets pushed aside under the open book, the top one sliding over the front edge
  if (A.practice) {
    T(0, 0).add(looseSheet(0.34, 0.46, 0.50, -0.02, -0.2, 0.0005, A.practice.B, { seed: 3, curl: [-1, 1, 0.004] }), W.practice, null, { noCast: true });
    T(0, 0).add(looseSheet(0.34, 0.46, 0.37, -0.21, 0.36, 0.0011, A.practice.A, { seed: 7, edgeZ: -0.352, curl: [1, 1, 0.003] }), W.practice, null, { noCast: true });
  }
  G.openBook(T(0.44, -0.08, -0.1).sub(M(0, 0.0016, 0)), W, { pw: 0.145, pd: 0.225 });
  G.bookCase(B, W, A, deskX + 0.72, deskH, deskZ + 0.20, 0.20, 0.28, 0.05, 0.1, 1);
  G.looseBooks(B, W, A, deskX + 0.72, deskH + 0.05, deskZ + 0.20, 0.18, 0.26, 0.018, 0.22, 2);
  G.looseBooks(B, W, A, deskX + 0.71, deskH + 0.068, deskZ + 0.18, 0.17, 0.25, 0.012, -0.18, 0);
  { const ry = Math.PI - 0.35, lx = 0.75, lz = -0.22; const lp = G.oilLamp(T(lx, lz, ry), W); lp.applyAxisAngle(new THREE.Vector3(0, 1, 0), ry); out.lampPos = lp.add(new THREE.Vector3(deskX + lx, deskH, deskZ + lz)); }
  G.sealAndPaste(T(0.40, 0.25, 0.2), W);

  // 字纸篓 half under the desk's east end, crumpled practice sheets in it and one that missed (r3: lived-in)
  G.wasteBasket(at(5.04, 0, 1.92, 0.4), W, { R: 0.125, H: 0.29 });
  col(4.9, 1.78, 5.18, 2.06, 0.4);

  if (R.yield) await R.yield();
  // ------------------------------------------------------------ 香几 with censer (front-east corner)
  {
    F.roundStand(at(5.56, 0, 2.24, 0.3), W, { H: 0.86, R: 0.17, mat: W.zitan });
    const cz = G.censer(at(5.56, 0.86, 2.24, 0.2), W);
    out.smokePos = new THREE.Vector3(5.56, 0.86 + cz.tipY + 0.002, 2.24);
    col(5.38, 2.06, 5.74, 2.42, 0.9);
  }

  if (R.yield) await R.yield();
  // ------------------------------------------------------------ 画缸 with rolled scrolls (front-west corner)
  {
    const P = at(2.74, 0, 2.30, 0.4);
    const prof = [[0.0001, 0], [0.15, 0], [0.165, 0.012], [0.2, 0.12], [0.205, 0.3], [0.198, 0.4], [0.205, 0.415], [0.2, 0.42]];
    P.add(lathe(prof, 48, { uvMode: 'unit' }), W.bwJar);
    P.add(lathe([[0.2, 0.42], [0.188, 0.41], [0.19, 0.04], [0.0001, 0.04]], 48), W.white);
    for (let i = 0; i < 9; i++) {
      const a = r() * Math.PI * 2, d = r() * 0.11; const L = 0.52 + r() * 0.3, rr = 0.019 + r() * 0.012;
      const tilt = 0.06 + r() * 0.24;
      const dir = new THREE.Vector3(Math.cos(a) * Math.sin(tilt), Math.cos(tilt), Math.sin(a) * Math.sin(tilt));
      const b = new THREE.Vector3(-Math.cos(a) * d, 0.045 + rr, -Math.sin(a) * d);
      const c = b.clone().addScaledVector(dir, L / 2);
      const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(1, 0, 0), dir);
      const m = new THREE.Matrix4().compose(c, q, new THREE.Vector3(1, 1, 1));
      G.rolledScroll(P, W, A, L, rr, m, i);
    }
    col(2.54, 2.1, 2.94, 2.5, 0.9);
  }

  if (R.yield) await R.yield();
  // ------------------------------------------------------------ 书格 pair on the gable wall
  const shelfX = 5.80 - 0.20;
  const fillShelf = (S, unit, info) => {
    const lv = info.shelves; const tops = info.tops; // usable heights
    const rr = rng(200 + unit);
    const stackCases = (x, y, maxH, v) => {
      let yy = y; let k = 0;
      while (yy < y + maxH - 0.07 && k < 4) { const h = 0.035 + rr() * 0.03; const turn = rr() < 0.12 ? Math.PI / 2 : 0; G.bookCase(S, W, A, x + (rr() - 0.5) * 0.02, yy, 0.02 + (rr() - 0.5) * 0.03 + (rr() < 0.2 ? 0.03 : 0), 0.19 + rr() * 0.035, turn ? 0.24 : 0.28, h, turn + (rr() - 0.5) * 0.16, v + k); yy += h + 0.001; k++; }
      if (rr() < 0.45) { const h = 0.01 + rr() * 0.008; G.looseBooks(S, W, A, x + (rr() - 0.5) * 0.03, yy, 0.03, 0.165, 0.245, h, (rr() - 0.5) * 0.4, v + 2); }
    };
    const stackLoose = (x, y, n, v) => { let yy = y; for (let k = 0; k < n; k++) { const h = 0.008 + rr() * 0.012; G.looseBooks(S, W, A, x + (rr() - 0.5) * 0.022, yy, 0.03 + (rr() - 0.5) * 0.03, 0.17 + rr() * 0.02, 0.25, h, (rr() - 0.5) * 0.22, v + k); yy += h; } };
    if (unit === 0) {
      stackCases(-0.3, lv[0], tops[0] - lv[0], 0); stackCases(-0.06, lv[0], tops[0] - lv[0] - 0.08, 1); stackCases(0.22, lv[0], 0.2, 2);
      stackCases(-0.29, lv[1], 0.2, 3); stackLoose(-0.05, lv[1], 7, 0);
      for (let k = 0; k < 4; k++) G.rolledScroll(S, W, A, 0.3, 0.022, M(0.27, lv[1] + 0.022 + k * 0.042 - (k > 1 ? 0.02 : 0), 0.06 - (k % 2) * 0.12 + (k > 1 ? 0.06 : 0), 0, Math.PI / 2 + (rr() - 0.5) * 0.2, 0), k);
      stackLoose(-0.28, lv[2], 9, 1); G.vaseSmall(S.sub(M(0.08, lv[2], 0.03)), W, W.celadon, 1.0); stackCases(0.29, lv[2], 0.14, 1);
      G.lidJar(S.sub(M(-0.22, lv[3], 0.02)), W, W.bwSmall, 1.0); stackCases(0.18, lv[3], 0.15, 2);
    } else {
      stackLoose(-0.29, lv[0], 14, 2); stackCases(-0.02, lv[0], tops[0] - lv[0] - 0.05, 3); stackCases(0.25, lv[0], 0.26, 0);
      for (let k = 0; k < 6; k++) G.rolledScroll(S, W, A, 0.36, 0.02 + rr() * 0.006, M(-0.18 + (k % 3) * 0.006, lv[1] + 0.021 + Math.floor(k / 3) * 0.04, -0.08 + (k % 3) * 0.075 + Math.floor(k / 3) * 0.035, 0, Math.PI / 2 + (rr() - 0.5) * 0.15, 0), k + 1);
      stackCases(0.2, lv[1], 0.22, 1);
      G.scholarRock(S.sub(M(-0.2, lv[2], 0.02, 0, 0.3, 0)), W, 11); stackLoose(0.18, lv[2], 6, 3);
      stackCases(-0.25, lv[3], 0.16, 0); stackLoose(0.05, lv[3], 5, 1);
      G.censer(S.sub(M(0.29, lv[3] - 0.012, 0.03, 0, 0.5, 0)), W, { noStick: true });
    }
  };
  for (const [unit, zc] of [[0, -0.70], [1, -2.10]]) {
    const S = at(shelfX, 0, zc, -Math.PI / 2);
    const info = F.bookshelf(S, W, { W: 0.96, D: 0.40, H: 1.86, mat: W.jumu, seed: unit + 3 });
    fillShelf(S, unit, info);
    col(shelfX - 0.2, zc - 0.48, shelfX + 0.2, zc + 0.48, 1.9);
  }

  if (R.yield) await R.yield();
  // ------------------------------------------------------------ 花几 + 瓶花 under the hanging scroll
  {
    F.flowerStand(at(5.55, 0, 0.70, 0.06), W, { A: 0.36, H: 0.92, mat: W.zitan });
    col(5.35, 0.5, 5.75, 0.9, 0.95);
    const V = at(5.55, 0.92, 0.70, 0.4);
    const v = G.vaseGall(V, W, { mat: W.celadon, s: 1.0 });
    G.osmanthusSprig(at(5.55, 0.92 + v.top - 0.02, 0.70, 2.4), W, 17);
    // r3b: florets dropped on the stand top and onto the floor beneath (nobody has swept since this morning)
    if (G.fallenFlowers) { G.fallenFlowers(at(5.55, 0.92, 0.70), W, 24, [0.07, 0.165], 5, 2.6); G.fallenFlowers(at(5.55, 0.0, 0.70), W, 14, [0.12, 0.42], 6, 2.8); }
    // hanging scroll on the gable wall, centred above the flower stand
    const sp = at(5.826, 0, 0.70, -Math.PI / 2);
    const sw = 0.56, sh = 1.92, top = 2.98;
    const g = new THREE.PlaneGeometry(sw, sh);
    sp.add(g, W.scroll, M(0, top - sh / 2, 0.006), { noCast: true, noWarp: true });   // hangs flat by its own weight
    // 天杆 top rod, 地杆 bottom roller with 轴头 knobs, hanging cord & nail
    sp.add(rboxMM(-sw / 2 - 0.004, top - 0.004, 0.0, sw / 2 + 0.004, top + 0.012, 0.012, { r: 0.002, grain: 'x' }), W.zitan);
    sp.add(cyl(0.014, 0.014, -sw / 2 - 0.004, sw / 2 + 0.004, 16).rotateZ(Math.PI / 2), W.scrollEdge, M(0, top - sh - 0.006, 0.02));
    for (const s of [-1, 1]) sp.add(lathe([[0.016, 0], [0.019, 0.01], [0.018, 0.03], [0.012, 0.04], [0.0001, 0.042]], 14).rotateZ(-s * Math.PI / 2), W.jade, M(s * (sw / 2 + 0.004), top - sh - 0.006, 0.02));
    sp.add(new THREE.TorusGeometry(0.0035, 0.0012, 4, 8), W.brass, M(0, top + 0.42, 0.004), { noCast: true });
    for (const s of [-1, 1]) sp.add(cyl(0.0012, 0.0012, 0, Math.hypot(0.2, 0.42), 4), W.cord, M(s * 0.2, top + 0.01, 0.008, 0, 0, s * Math.atan2(0.2, 0.42)), { noCast: true });
    sp.add(cyl(0.004, 0.003, 0, 0.02, 6).rotateX(Math.PI / 2), W.nail, M(0, top + 0.42, -0.004), { noCast: true });
  }

  if (R.yield) await R.yield();
  // ------------------------------------------------------------ 榻 + 炕桌 under the rear window (窗下设榻)
  {
    const xc = 4.55, zc = -4.13 + 0.39;
    const P = at(xc, 0, zc, 0);
    F.daybed(P, W, { L: 1.80, D: 0.78, H: 0.48, mat: W.jumu });
    col(xc - 0.9, zc - 0.39, xc + 0.9, zc + 0.39, 0.6);
    F.kangTable(at(xc + 0.42, 0.48, zc - 0.02, 0), W, { L: 0.66, D: 0.42, H: 0.27, mat: W.zitan });
    out.rings.kang = { y: 0.75, list: [[xc + 0.24, zc + 0.1, 0.027, -0.6], [xc + 0.6, zc - 0.12, 0.024, -0.45], [xc + 0.58, zc - 0.1, 0.024, -0.3]] };
    G.teaSet(at(xc + 0.40, 0.75, zc - 0.03, 2.4), W);
    // brocade back cushion leaning on the rear wall, a folded cotton throw at the west end
    B.add(R.softBox(0.52, 0.12, 0.36, { r: 0.05, bulge: 0.35, pinch: 0.4, dent: 0.22, dentR: 0.6, seed: 4, wrinkle: 0.005 }), W.cushion, M(xc - 0.35, 0.64, zc - 0.27, 1.25, 0.05, 0));
    // r5 (audit detail#20): corded piping along the cushion's seam (rounded-rectangle outline at mid-thickness),
    // wavering a little where the stuffing pushes it
    {
      const pts = [], hw = 0.26, hd = 0.18, rr = 0.05, n = 64;
      const per = 2 * (2 * (hw - rr) + 2 * (hd - rr)) + 2 * Math.PI * rr;
      for (let i = 0; i < n; i++) {
        let t = i / n * per; let x, z;
        const seg = [[2 * (hw - rr), (u) => [-hw + rr + u, -hd]], [Math.PI * rr / 2, (u) => { const a = -Math.PI / 2 + u / rr; return [hw - rr + Math.cos(a) * rr, -hd + rr + Math.sin(a) * rr]; }],
          [2 * (hd - rr), (u) => [hw, -hd + rr + u]], [Math.PI * rr / 2, (u) => { const a = u / rr; return [hw - rr + Math.cos(a) * rr, hd - rr + Math.sin(a) * rr]; }],
          [2 * (hw - rr), (u) => [hw - rr - u, hd]], [Math.PI * rr / 2, (u) => { const a = Math.PI / 2 + u / rr; return [-hw + rr + Math.cos(a) * rr, hd - rr + Math.sin(a) * rr]; }],
          [2 * (hd - rr), (u) => [-hw, hd - rr - u]], [Math.PI * rr / 2, (u) => { const a = Math.PI + u / rr; return [-hw + rr + Math.cos(a) * rr, -hd + rr + Math.sin(a) * rr]; }]];
        for (const [len, f] of seg) { if (t <= len) { [x, z] = f(t); break; } t -= len; }
        pts.push([x * 1.006, 0.0016 * noise.noise2(i * 0.37, 4.2), z * 1.006]);
      }
      B.add(tube(pts, 0.0045, { closed: true, radial: 8, segs: 160 }), W.cord, M(xc - 0.35, 0.64, zc - 0.27, 1.25, 0.05, 0), { noCast: true });
    }
    // a handscroll half unrolled on the mat (someone was looking at it with the tea), a folded throw at the end
    G.handscroll(at(xc - 0.36, 0.48, zc + 0.06, 0.04), W, A, { open: 0.5, H: 0.27 });
    G.ruyi(at(xc + 0.3, 0.473, zc + 0.29, 0.08), W);
    B.add(R.softBox(0.30, 0.045, 0.34, { r: 0.02, sag: 0.006, wrinkle: 0.006, seed: 8 }), W.throwCloth, M(xc - 0.79, 0.502, zc + 0.12, 0, 0.12, 0));
  }

  if (R.yield) await R.yield();
  // ------------------------------------------------------------ 琴桌 + 古琴, free-standing before the shelves
  {
    const xc = 4.34, zc = -1.42;
    F.qinTable(at(xc, 0, zc, Math.PI / 2), W, { L: 1.16, D: 0.42, H: 0.70, mat: W.jumu });
    col(xc - 0.21, zc - 0.58, xc + 0.21, zc + 0.58, 0.72);
    // qin: head to the player's right (south), player sits on the west side facing the shelves
    G.guqin(at(xc + 0.01, 0.70, zc + 0.08, -Math.PI / 2), W, A.qin);
    F.drumStool(at(xc - 0.62, 0, zc + 0.02, 0.2), W, { mat: W.jumu, cushion: W.cushion });
    col(xc - 0.8, zc - 0.16, xc - 0.44, zc + 0.2, 0.5);
  }

  if (R.yield) await R.yield();
  // ------------------------------------------------------------ standing silk lantern (灯檠)
  {
    const x = 5.0, z = -2.86;
    const P = at(x, 0, z, 0.25);
    const top = F.crossStand(P, W, { H: 1.22, B: 0.42, mat: W.jumu });
    const lp = G.silkLantern(at(x, top, z, 0.25), W, W.lanternSilkA, { A: 0.22, H: 0.30 });
    out.standLampPos = new THREE.Vector3(x, top + lp.y, z);
    col(x - 0.2, z - 0.2, x + 0.2, z + 0.2, 1.6);
  }
  return out;
}


