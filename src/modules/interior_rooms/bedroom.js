// 卧房 (west bay): 架子床 with 万字围子 and silk 帐幔 drawn back on brass hooks, bedding,
// 脚踏 with shoes, 衣架 with a draped robe, 镜台 on a 条桌 by the window, 坐墩,
// 面盆架 with brass basin & towel, 顶箱柜, 衣箱 pair under the rear window, 三扇屏风, 灯台 + candle.
import * as THREE from 'three';
import { M, rbox, rboxMM, cyl, lathe, extrude, sweep, rrectProfile, tube, scaleUV } from './kit.js';
import * as F from './furniture.js';
import * as G from './goods.js';
import { tiedCurtain, hangingPanel, drapeOverBar, clothTrim, softBox, spreadQuilt } from './textiles.js';
import { rng } from '../../core/util.js';

const sm = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

export async function buildBedroom(R) {   // r5: async, yields between sections (CONTRACT 11.9)
  const { W, at, col } = R;
  const B = R.B;
  const out = {};
  void rng;

  if (R.yield) await R.yield();
  // ------------------------------------------------------------ 架子床 along the west gable
  const bx = -4.99, bz = -1.55;
  const Pb = at(bx, 0, bz, Math.PI / 2);   // local +Z (opening) faces east, local +X points north
  const bed = F.canopyBed(Pb, W, { L: 2.16, D: 1.42, seat: 0.52, top: 2.24, doorX: 0.56, mat: W.hhl });
  col(bx - 0.71, bz - 1.08, bx + 0.71, bz + 1.08, 2.2);
  {
    const { L, D, SH, TH, px, pz, doorX } = bed;
    // 褥 mattress, 凉席 mat, folded quilt at the back, pillow at the head (local -X = south)
    const mw = L - 0.15, md = D - 0.15;
    Pb.add(softBox(mw, 0.07, md, { r: 0.03, bulge: 0.06, wrinkle: 0.003, seed: 2, nx: 30, nz: 20 }), W.mattress, M(0, SH + 0.03, 0));
    Pb.add(rboxMM(-mw / 2 + 0.03, SH + 0.066, -md / 2 + 0.03, mw / 2 - 0.03, SH + 0.071, md / 2 - 0.03, { r: 0.002, grain: 'x' }), W.mat, null, { noCast: true });
    const top = SH + 0.071;
    // cloth binding around the mat
    for (const [x0, z0, x1, z1] of [[-mw / 2 + 0.03, -md / 2 + 0.03, mw / 2 - 0.03, -md / 2 + 0.05], [-mw / 2 + 0.03, md / 2 - 0.05, mw / 2 - 0.03, md / 2 - 0.03], [-mw / 2 + 0.03, -md / 2 + 0.05, -mw / 2 + 0.05, md / 2 - 0.05], [mw / 2 - 0.05, -md / 2 + 0.05, mw / 2 - 0.03, md / 2 - 0.05]]) Pb.add(rboxMM(x0, SH + 0.066, z0, x1, SH + 0.0725, z1, { r: 0.002 }), W.matBinding, null, { noCast: true });
    // r3: the bed has been slept in: a quilt spread over the lower two thirds, its head edge turned back (lining up),
    // the far corner turned further; a spare quilt folded at the back-foot corner (layers of uneven thickness,
    // offset and twisted, compressed under their own weight)
    const qt0 = 0.04;   // r3b: a padded quilt, not a sheet
    {
      const q = spreadQuilt({ x0: -L / 2 + 0.5, x1: mw / 2 - 0.08, z0: -md / 2 + 0.07, z1: md / 2, t: qt0, hang: 0.075, turn: 0.15, corner: 0.11, seed: 7 });
      Pb.add(q.cover, W.quilt, M(0, top, 0), { noCast: true });
      Pb.add(q.lining, W.quiltLining, M(0, top, 0), { noCast: true });
      Pb.add(tube(q.rollPts, qt0 * 0.5, { radial: 10, segs: 30, caps: true }), W.quiltLining, M(0, top, 0), { noCast: true });
    }
    // r5: a spare quilt folded small (0.42 x 0.30) and set between the gi probe columns (hall grid 0.5 m: bed-local
    // x 0.45 / 0.95, z -0.51 / -0.01, 21 cm above the mattress). Folded 0.6 m wide under a probe it pocketed that probe
    // and the 围子 behind the gauze went blotchy dark (full-scene A/B: shots/r5/interior_rooms/dbg/_noq.png)
    const qx = 0.70, qz = -D / 2 + 0.45, qw = 0.42, qd = 0.30;
    let qy = top + qt0 + 0.004;
    for (let i = 0; i < (R.skip('quiltstack') ? 0 : 3); i++) {   // ?irskip=quiltstack (debug)
      const qt = 0.038 * [1.12, 0.92, 0.84][i], dx = [0.0, 0.014, -0.01][i], dz = [0.006, -0.01, 0.004][i], ry = [0.02, -0.028, 0.045][i];
      Pb.add(softBox(qw - i * 0.012, qt, qd - i * 0.008, { r: qt * 0.45, bulge: 0.08, sag: 0.003 + i * 0.001, wrinkle: 0.0035, seed: 5 + i, nx: 22, ny: 3, nz: 12 }), W.quilt, M(qx + dx, qy + qt / 2, qz + dz, 0, ry, 0));
      if (i < 2) {   // the fold joining layer i and i+1: a soft half-roll on alternating sides
        const side = i % 2 ? -1 : 1;
        const fz = qz + dz + side * (qd / 2 - qt * 0.5);
        Pb.add(tube([[qx + dx - qw / 2 + 0.03, qy + qt, fz], [qx + dx, qy + qt + 0.003, fz + side * 0.006], [qx + dx + qw / 2 - 0.03, qy + qt - 0.002, fz - side * 0.002]], qt * 0.95, { radial: 12, segs: 16, caps: true }), W.quilt, null, {});
      }
      qy += qt * 0.96;
    }
    // pillow (枕) with embroidered end panels
    const pl = { x: -L / 2 + 0.27, z: -0.12 };   // r5: clear of the end gauze (11 cm in)
    Pb.add(softBox(0.21, 0.11, 0.5, { r: 0.045, bulge: 0.28, pinch: 0.45, wrinkle: 0.003, dent: 0.32, dentR: 0.5, dentX: 0.15, dentZ: 0.08, seed: 9, nx: 18, nz: 28 }), W.pillow, M(pl.x, top + 0.052, pl.z, 0, 0.05, 0));
    for (const s of [-1, 1]) {
      const g = new THREE.PlaneGeometry(0.16, 0.09);
      Pb.add(g, W.pillowEnd, M(pl.x + s * 0.0125, top + 0.058, pl.z + s * 0.2515, 0, s > 0 ? 0.05 : Math.PI + 0.05, 0), { noCast: true });
    }
    // 帐幔: a gauze 帐 hung inside the frame. Front pair hooked back to the door posts (swag + bunch, hem lifting
    // toward the opening), end and back panels hanging straight from ties along the top frame, tucked at the mattress.
    const railY = TH - 0.075, dropH = railY - (top + 0.02);
    const fz = pz - 0.085;
    const tieY = 1.30, ty = tieY - railY, hemY = top + 0.012 - railY;
    const TZB = 0.004;   // r5: bunch centre just behind the curtain line: the gathered bunch stays clear of the door post
    for (const s of [-1, 1]) {
      const g = tiedCurtain({ x0: s * (px - 0.035), x1: s * 0.012, tx: s * doorX, ty, tz: TZB, hemY, bunchW: 0.085, seed: s > 0 ? 8 : 3, fullness: 1.45, foldsPerM: 10.5, nu: 170, nv: 130 });
      Pb.add(g, W.silkHeavy, M(0, railY, fz), { noCast: true, noAO: true });
      // r5: turned-up hem = a second gauze layer (same mesh) + a smooth 2 mm rolled edge (no opaque stepped blocks)
      Pb.add(g.userData.hemBand, W.silkHeavy, M(0, railY, fz), { noCast: true, noAO: true });
      { const hr = g.userData.hemRoll; Pb.add(tube(hr.pts, hr.r * 0.75, { radial: 6, segs: hr.segs }), W.silkHeavy, M(0, railY, fz), { noCast: true, noAO: true }); }   // rolled gauze, translucent (an opaque cord read as white lines where the hem climbs)
    }
    // r5 (audit detail#2 / arch#17): end and back panels hang 11 cm inside the post line (was 7.5). fx gi matches every
    // fragment to the prepass surface within a depth tolerance; the blended gauze is not in the prepass, so where its
    // folds came within ~3 cm of the 围子 / corner posts it took THEIR crevice AO: black streaks in the back corners.
    const gin = 0.11, ginE = R.ginEnd ?? 0.11;   // ginE: end panels (debug ?irgin=)
    for (const s of [-1, 1]) {
      const end = hangingPanel({ W: 2 * pz - 0.075 - gin, H: dropH, seed: 11 + s, fullness: 1.25 });
      const em = M(s * (px - ginE), railY, s > 0 ? pz - 0.075 : -pz + gin, 0, s > 0 ? Math.PI / 2 : -Math.PI / 2, 0);
      Pb.add(end, W.silk, em, { noCast: true, noAO: true });
      Pb.add(end.userData.hem, W.gauzeHem, em, { noCast: true });
    }
    const back = hangingPanel({ W: 2 * px - 2 * ginE, H: dropH, seed: 21, fullness: 1.22 });
    Pb.add(back, W.silk, M(-px + ginE, railY, -pz + gin), { noCast: true, noAO: true });
    Pb.add(back.userData.hem, W.gauzeHem, M(-px + ginE, railY, -pz + gin), { noCast: true });
    // canopy cloth (帐顶) and embroidered valance (帐檐) across the front
    const cg = new THREE.PlaneGeometry(2 * px - 0.1, 2 * pz - 0.1, 8, 6); cg.rotateX(Math.PI / 2);
    { const p = cg.attributes.position; for (let i = 0; i < p.count; i++) p.setY(i, -0.012 * Math.cos(p.getX(i) / px * Math.PI / 2) * Math.cos(p.getZ(i) / pz * Math.PI / 2)); cg.computeVertexNormals(); scaleUV(cg, 2 * px, 2 * pz); }
    Pb.add(cg, W.silk, M(0, TH - 0.062, 0), { noCast: true, noAO: true });
    const vg = new THREE.PlaneGeometry(2 * px - 0.06, 0.16, 60, 2);
    { const p = vg.attributes.position; for (let i = 0; i < p.count; i++) p.setZ(i, 0.005 * Math.sin(p.getX(i) * 38) + 0.002 * Math.sin(p.getX(i) * 97)); vg.computeVertexNormals(); }
    Pb.add(vg, W.valance, M(0, TH - 0.06 - 0.085, pz - 0.035), { noCast: true });
    // brass 帐钩: rosette on the door post, hook arm wrapping the gathered bunch, red tassel; a 香囊 on the south hook
    for (const s of [-1, 1]) {
      const x = s * doorX, z = pz - 0.026;
      const bc = [x, tieY, fz + TZB];                        // bunch centre
      Pb.add(cyl(0.017, 0.017, 0, 0.003, 16).rotateX(Math.PI / 2), W.brass, M(x, tieY + 0.04, z - 0.0015, 0, Math.PI, 0), { noCast: true });
      Pb.add(tube([[x, tieY + 0.04, z - 0.003], [x, tieY + 0.035, z - 0.02], [x, tieY + 0.012, bc[2] + 0.05]], 0.0028, { radial: 6, segs: 8 }), W.brass, null, { noCast: true });
      Pb.add(new THREE.TorusGeometry(0.052, 0.003, 6, 24, Math.PI * 1.45).rotateX(Math.PI / 2), W.brass, M(bc[0], bc[1], bc[2], 0, Math.PI / 2 - 0.72 * Math.PI, 0), { noCast: true });
      Pb.add(lathe([[0.0001, 0], [0.005, -0.006], [0.009, -0.09], [0.0001, -0.095]], 8), W.tasselRed, M(x - s * 0.04, tieY - 0.004, bc[2] + 0.042), { noCast: true });   // r5: hangs from the ring's front, beside the post
      Pb.add(lathe([[0.0001, 0], [0.004, 0.002], [0.0045, 0.01], [0.0001, 0.014]], 8), W.tasselRed, M(x - s * 0.04, tieY - 0.004, bc[2] + 0.042), { noCast: true });
      if (s < 0) {   // 香囊: embroidered teardrop pouch on a silk cord, knot and tassel below
        const sx = x + 0.035, sz = bc[2] + 0.062, y0 = tieY - 0.02;
        Pb.add(tube([[x + 0.004, tieY + 0.006, bc[2] + 0.054], [sx - 0.004, y0 - 0.03, sz], [sx, y0 - 0.08, sz]], 0.0012, { radial: 4, segs: 8 }), W.cordRed, null, { noCast: true });
        Pb.add(lathe([[0.0001, 0], [0.012, 0.004], [0.026, 0.02], [0.03, 0.04], [0.024, 0.06], [0.012, 0.072], [0.007, 0.078], [0.009, 0.084], [0.0001, 0.086]], 18, { member: 'none' }).scale(1, 1, 0.62), W.sachet, M(sx, y0 - 0.17, sz, 0, 0.3, 0.05), { noCast: true });
        Pb.add(new THREE.SphereGeometry(0.006, 8, 6), W.cordRed, M(sx, y0 - 0.176, sz), { noCast: true });
        Pb.add(lathe([[0.0001, 0], [0.004, -0.004], [0.008, -0.075], [0.0001, -0.08]], 8), W.tasselRed, M(sx, y0 - 0.18, sz), { noCast: true });
      }
    }
  }
  // 脚踏 with a pair of shoes
  {
    const P = at(bx + 0.71 + 0.2, 0, bz + 0.05, Math.PI / 2);
    F.footstool(P, W, { L: 0.94, D: 0.36, H: 0.16, mat: W.hhl });
    G.shoes(P.sub(M(0.12, 0.16, 0.01, 0, 0.12, 0)), W);
    col(bx + 0.73, bz + 0.05 - 0.47, bx + 1.09, bz + 0.05 + 0.47, 0.55);
  }

  // r3 lived-in: a 渣斗 on the floor by the bed head, a round fan dropped beside the 脚踏
  G.zhadou(at(-4.15, 0, -0.62, 0.3), W, 0.95);
  col(-4.24, -0.71, -4.06, -0.53, 0.4);
  G.roundFan(at(-3.7, 0.0, -1.0, 0.65), W, W.fanSilk);

  if (R.yield) await R.yield();
  // ------------------------------------------------------------ 衣架 with a robe, along the partition
  {
    const x = -2.72, z = -2.66;
    const P = at(x, 0, z, -Math.PI / 2 + 0.12);
    const rk = F.clothesRack(P, W, { W: 1.78, H: 1.74, mat: W.hhl });
    // robe (道袍) hung with the sleeves spread along the 搭脑: long body, wide rounded sleeves (袂)
    const half = 0.72;
    const robeDrop = (xx, side) => {
      const a = Math.abs(xx);
      const body = side > 0 ? 1.2 : 1.16;
      const sleeve = 0.5 - 0.16 * ((a - 0.53) / 0.23) ** 2;           // rounded sleeve bottom, lowest mid-sleeve
      return body + (Math.max(0.2, sleeve) - body) * sm(0.27, 0.35, a);
    };
    const drops = drapeOverBar({ W: half * 2, barR: 0.024, seed: 4, nu: 76, nv: 44, belly: 1.0, foldK: 1.0, drop: robeDrop });
    for (const g of drops) P.add(g, W.robe, M(0, rk.railY + 0.006, 0), {});
    // 交领 crossed collar: dark edging from the right shoulder down to the left side, then the front edge
    const smp = drops.sample;
    const RT = P.sub(M(0, rk.railY + 0.006, 0));
    RT.add(clothTrim(smp, [[0.13, 0.0], [0.05, 0.14], [-0.04, 0.29], [-0.105, 0.4], [-0.125, 0.48], [-0.13, 0.6], [-0.13, 0.85], [-0.13, 1.17]], 1, 0.05, 0.0075, 110), W.robeTrim, null, { noCast: true });
    RT.add(clothTrim(smp, [[0.10, 0.0], [-0.01, 0.17], [-0.10, 0.33]], 1, 0.022, 0.0055, 24), W.robeCollar, null, { noCast: true });   // white 护领
    for (const sd of [1, -1]) for (const sx of [-1, 1]) RT.add(clothTrim(smp, [[sx * (half - 0.025), 0.0], [sx * (half - 0.025), robeDrop(sx * (half - 0.025), sd) - 0.01]], sd, 0.05, 0.003, 12), W.robeTrim, null, { noCast: true });   // cuffs
    // belt/sash hanging over the lower rail
    const sash = drapeOverBar({ W: 0.09, barR: 0.016, drop: () => 0.42, seed: 9, nu: 6, nv: 16, belly: 0, foldK: 0.3 });
    for (const g of sash) P.add(g, W.sash, M(0.42, 0.46, 0), { noCast: true });
    col(x - 0.3, z - 0.89, x + 0.3, z + 0.89, 1.7);
  }

  if (R.yield) await R.yield();
  // ------------------------------------------------------------ dressing table by the window
  {
    const x = -5.46, z = 2.06;
    const P = at(x, 0, z, Math.PI / 2);   // front faces east
    F.recessedTable(P, W, { L: 1.0, D: 0.46, H: 0.79, legIn: 0.11, legR: 0.022, mat: W.jumu });
    col(x - 0.23, z - 0.5, x + 0.23, z + 0.5, 0.82);
    const T = (lx, lz, ry = 0) => P.sub(M(lx, 0.79, lz, 0, ry, 0));
    mirrorStand(T(0.05, -0.02, 0), W);
    // the 妝奩 stands open: lid back, combs / hairpins / pearls inside, rouge dish set out in front
    G.vanityBox(T(-0.29, -0.03, 0.08), W);
    G.lacquerBox(T(-0.1, 0.16), W, 0.028, 0.026, W.white);
    G.lacquerBox(T(-0.04, 0.19), W, 0.022, 0.02, W.celadon);
    G.comb(T(0.2, 0.15, 0.4), W);
    G.roundFan(T(-0.41, 0.18, 2.6), W, W.fanSilk);
    const lp = G.silkLantern(T(0.37, 0.0, 0.2), W, W.lanternSilkB, { A: 0.15, H: 0.21 });
    out.tableLampPos = new THREE.Vector3(x, 0.79 + lp.y, z - 0.37);
    // drum stool in front
    F.drumStool(at(-4.86, 0, 1.98, 0.5), W, { mat: W.jumu, cushion: W.cushionB });
    col(-5.05, 1.79, -4.67, 2.17, 0.5);
    // small horizontal landscape (横披) above the table
    const hp = at(-5.826, 0, 2.06, Math.PI / 2);
    hp.add(new THREE.PlaneGeometry(0.88, 0.36), W.hengpi, M(0, 1.98, 0.005), { noCast: true, noWarp: true });
    for (const s of [-1, 1]) hp.add(cyl(0.011, 0.011, -0.18, 0.18, 12), W.scrollEdge, M(s * 0.445, 1.98, 0.016), { noCast: true });
  }

  if (R.yield) await R.yield();
  // ------------------------------------------------------------ 兰花 on a round stand (gable bay 0..1.4)
  {
    const x = -5.56, z = 0.72;
    F.roundStand(at(x, 0, z, 0.5), W, { H: 0.74, R: 0.15, mat: W.zitan });
    G.orchidPot(at(x, 0.74, z, 0.3), W, 23);
    col(x - 0.16, z - 0.16, x + 0.16, z + 0.16, 0.8);
  }

  if (R.yield) await R.yield();
  // ------------------------------------------------------------ 三扇屏风 at the head of the bed
  {
    // folded tight against the gable at the bed head (keeps the draught off the pillow, leaves the bed in view)
    const P = at(-5.68, 0, -0.17, 0);
    F.foldingScreen(P, W, { pw: 0.45, H: 1.32, angles: [-0.85, 0.8, -0.85], mat: W.zitan, silk: W.screenSilk });
    col(-5.7, -0.2, -4.8, 0.24, 1.35);
  }

  if (R.yield) await R.yield();
  // ------------------------------------------------------------ 灯台 with candle beside the bed
  {
    const x = -3.82, z = -0.2;
    const P = at(x, 0, z, 0.3);
    const top = F.crossStand(P, W, { H: 1.05, B: 0.38, mat: W.jumu, round: true });
    const fp = G.candleOnPricket(at(x, top, z), W, { h: 0.15, r: 0.013 });
    out.candlePos = new THREE.Vector3(x, top, z).add(fp);
    col(x - 0.17, z - 0.17, x + 0.17, z + 0.17, 1.2);
  }

  if (R.yield) await R.yield();
  // ------------------------------------------------------------ rear wall: 面盆架, 衣箱, 顶箱柜
  {
    const x = -5.30, z = -3.70;
    const P = at(x, 0, z, 0);
    const ws = F.washStand(P, W, { H: 1.72, mat: W.hhl });
    G.basin(at(x, ws.basinY - 0.01, z + 0.0), W, 0.198);
    // towel over the crest rail
    const tw = drapeOverBar({ W: 0.34, barR: 0.02, drop: (xx, side) => (side > 0 ? 0.42 : 0.36) + 0.03 * Math.sin(xx * 9), seed: 6, nu: 18, nv: 22, foldK: 0.5, belly: 0.4 });
    for (const g of tw) P.add(g, W.towel, M(0.05, ws.rackY + 0.004, ws.rackZ, 0, 0, 0.02), { noCast: true });
    col(x - 0.26, z - 0.25, x + 0.26, z + 0.25, 1.0);
  }
  {
    const x = -4.04, z = -3.90;
    F.chestStand(at(x, 0, z, 0), W, { L: 0.78, D: 0.46, H: 0.14, mat: W.jumu });
    F.chest(at(x, 0.14, z + 0.01, 0), W, { L: 0.72, D: 0.42, H: 0.30, mat: W.zitan, uo: 0.3 });
    F.chest(at(x + 0.01, 0.44, z + 0.015, 0.025), W, { L: 0.70, D: 0.40, H: 0.28, mat: W.zitan, uo: 1.7 });
    G.foldedRobe(at(x - 0.04, 0.722, z + 0.03, -0.06), W, softBox, { w: 0.48, d: 0.3 });
    col(x - 0.39, z - 0.23, x + 0.39, z + 0.23, 0.8);
  }
  {
    const x = -2.88, z = -3.88;
    F.wardrobe(at(x, 0, z, 0), W, { W: 0.86, D: 0.50, H1: 1.70, H2: 0.56, mat: W.jumu });
    col(x - 0.43, z - 0.25, x + 0.43, z + 0.25, 2.3);
  }
  return out;
}

/** 镜台: small cabinet base with drawer, slanted lattice rest, lotus-leaf bracket, bronze mirror. */
function mirrorStand(P, W) {
  const w = W.zitan;
  const bw = 0.30, bd = 0.24, bh = 0.075;
  P.add(rboxMM(-bw / 2, 0.01, -bd / 2, bw / 2, bh, bd / 2, { r: 0.004, grain: 'x' }), w);
  P.add(rboxMM(-bw / 2 - 0.004, bh, -bd / 2 - 0.004, bw / 2 + 0.004, bh + 0.012, bd / 2 + 0.004, { r: 0.004, grain: 'x' }), w);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) P.add(rbox(0.022, 0.012, 0.022, { r: 0.004 }), w, M(sx * (bw / 2 - 0.016), 0.006, sz * (bd / 2 - 0.016)));
  P.add(rboxMM(-bw / 2 + 0.02, 0.022, bd / 2, bw / 2 - 0.02, bh - 0.01, bd / 2 + 0.003, { r: 0.002, grain: 'x' }), w);
  F.brassPull(P, W, 0, (0.022 + bh - 0.01) / 2, bd / 2 + 0.003, 0.6);
  // slanted back rest (two rails + 卍 lattice) leaning back ~22°
  const tilt = -0.38, h = 0.34, y0 = bh + 0.012, z0 = -bd / 2 + 0.03;
  const S = P.sub(M(0, y0, z0, tilt, 0, 0));
  for (const s of [-1, 1]) S.add(rbox(0.018, h, 0.018, { r: 0.004, grain: 'y' }), w, M(s * 0.12, h / 2, 0));
  S.add(rbox(0.26, 0.016, 0.018, { r: 0.004, grain: 'x' }), w, M(0, h - 0.008, 0));
  S.add(rbox(0.26, 0.016, 0.018, { r: 0.004, grain: 'x' }), w, M(0, 0.04, 0));
  F.wanLattice(S.sub(M(0, (h + 0.04) / 2, 0)), w, 0.222, h - 0.07, 0.016, 0.0045, 0.01);
  // lotus-leaf bracket (荷叶托) at the bottom of the rest
  S.add(extrude([[-0.07, 0], [0.07, 0], [0.06, 0.012], [0.03, 0.02], [0.0, 0.016], [-0.03, 0.02], [-0.06, 0.012]], 0.03, { grain: 'x' }), w, M(0, 0.07, 0.03));
  // the mirror leaning on the rest, its rim on the bracket
  G.bronzeMirror(S.sub(M(0, 0.07 + 0.11 + 0.012, 0.03, 0, 0, 0)), W, 0.11);
}
void rbox; void sweep; void rrectProfile;
