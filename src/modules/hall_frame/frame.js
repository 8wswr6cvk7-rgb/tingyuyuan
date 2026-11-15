// hall_frame — 大木作: columns on 鼓磴, 抬梁 interior frames (扁作 月梁, 驼峰, 坐斗, 梁垫/蜂头, 蒲鞋头,
// 山界梁, 脊童柱 + 斗三升, 山雾云, 抱梁云), 穿斗 gable frames, purlins 桁, 枋 ties, 连机, porch 弓形轩.
// Load path is literal: column -> beam/斗 -> purlin; every member rests on or tenons into another.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { lathe, loft, beam, boxMM, roundRect, extrude, shade, uvShift, finish, member, frameFor, bandPolygon, grid } from './geom.js';
import { catmull, drumProfile, drumBase, columnLean } from './drum.js';   // r6: drum spec + 侧脚 shared with hall_joinery

const V3 = THREE.Vector3;
const sm = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/** r6: the whole frame in one go (node harnesses); hall_frame.js drives buildFrameSteps with yields in between */
export function buildFrame(ctx, S, B, r) { const it = buildFrameSteps(ctx, S, B, r); let s; while (!(s = it.next()).done); return s.value; }

export function* buildFrameSteps(ctx, S, B, r) {
  const H = S.H;
  const out = { columns: [] };          // [{x,z,r,top,interior}]
  const IZ = (z) => z < 2.76 && z > -4.16;    // inside the enclosed rooms (front wall line at zr 2.8)

  // ---------------------------------------------------------------- colour helpers
  const woodK = () => { const k = 0.86 + 0.18 * r(); const h = (r() - 0.5) * 0.06; return [k * (1 + h), k, k * (1 - h * 1.5) * 0.98]; };
  // r5: smoke darkening toward the purlins matches the 望砖 field (roof.js): browner and ~35 % darker at the ridge
  const soot = (g, interior) => shade(g, (x, y) => { if (!interior) return 1 - 0.08 * sm(3.0, 4.5, y); const s = sm(3.2, 6.1, y); return [1 - 0.3 * s, 1 - 0.34 * s, 1 - 0.38 * s]; });
  const wood = (key, g, interior, opts = {}) => {
    const k = opts.k || woodK();
    shade(g, () => k);
    soot(g, interior);
    uvShift(g, r() * 7, r() * 3);
    B.add(`${key}|${interior ? 'int' : 'ext'}`, g);
    return g;
  };

  // ---------------------------------------------------------------- columns
  function column(x, z, d, top, opts = {}) {
    const r0 = d / 2, base = opts.base ?? drumBase(d);
    const Hc = top - base;
    const taper = 0.016 * (Hc / 3.4);
    const juan = 0.014;                       // 卷杀 at the head
    const prof = [];
    const ys = [0, 0.015, 0.08, 0.16, 0.25, 0.3, 0.32, 0.34, 0.36, 0.38, 0.4, 0.42, 0.45, 0.6, 0.9, 1.7, 2.5];   // r5: rings for the weathered foot band
    for (const y of ys) if (y < Hc - 0.32) prof.push([r0 - taper * (y / Hc), base + y]);
    for (const k of [0.32, 0.22, 0.15, 0.09, 0.045, 0.015, 0]) {
      const y = Hc - k, a = 1 - k / 0.32;                // 0..1 over the head
      const rr = r0 - taper * (y / Hc) - juan * (1 - Math.sqrt(Math.max(0, 1 - a * a)));
      prof.push([rr, base + y]);
    }
    const ph = r() * 6.28, ph2 = r() * 6.28, ov = 0.004 + 0.004 * r();
    const g = lathe(prof, 28, { x, z, capTop: true, wobble: (a, y) => 1 + ov * Math.cos(2 * a + ph) + 0.002 * Math.sin(5 * a + ph2) * (1 - y / 4) });
    // 椀口: the head is cut into a saddle that cradles the round purlin (its ears rise beside the purlin)
    if (!opts.flatTop) {
      const Rp = S.R + 0.003, pos = g.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        if (pos.getY(i) < top - 0.0008) continue;
        const dz = pos.getZ(i) - z;
        const rise = Math.abs(dz) < Rp ? Rp - Math.sqrt(Rp * Rp - dz * dz) : Rp;
        pos.setY(i, top - 0.004 + Math.min(0.05, rise));
      }
      g.computeVertexNormals();
    }
    // grime & hand polish band near the base
    shade(g, (px, py) => 0.80 + 0.2 * sm(base, base + 0.55, py));
    // r5 (detail#6): porch eave columns stand in the splash of the rain: the bottom 30-40 cm is UV-greyed (lacquer
    // gone, fir silvered) with a ragged dark tide line at its top and darker damp just above the drum
    if (opts.porch) {
      const ph3 = r() * 6.28;
      shade(g, (px, py, pz) => {
        const h = py - base, a = Math.atan2(pz - z, px - x);
        const top = 0.34 + 0.04 * Math.sin(3 * a + ph3) + 0.025 * Math.sin(7 * a - ph3) + 0.015 * Math.sin(13 * a + 2 * ph3);
        const band = 1 - sm(top - 0.035, top, h);
        const tide = Math.exp(-(((h - top + 0.005) / 0.02) ** 2));
        const damp = 1 - sm(0.0, 0.12, h);
        const grey = band * (0.5 + 0.5 * (1 - Math.max(0, h) / top));
        const k = (1 - 0.35 * tide) * (1 - 0.22 * damp);
        return [k, k * (1 + 0.04 * grey), k * (1 + 0.5 * grey)];   // blue excess = silvering cue for hfmat WOOD_GREY
      });
    }
    // r3b: hands on the columns beside the walks and doors: a darker, greasy band at 0.95-1.45 m, patchy around the shaft
    if (opts.handled) {
      const hp = r() * 6.28;
      shade(g, (px, py, pz) => {
        const a = Math.atan2(pz - z, px - x);
        const band = Math.exp(-(((py - 1.18) / 0.2) ** 2)) * (0.55 + 0.45 * Math.cos(a - opts.handled + 0.4 * Math.sin(3 * a + hp)));
        return [1 - 0.12 * band, 1 - 0.13 * band, 1 - 0.13 * band];
      });
    }
    // r3b: 侧脚 — the shaft leans: its foot is set out a few mm from the head (the joinery at the head stays put)
    const lean = opts.lean || [0, 0];
    if (lean[0] || lean[1]) {
      const pos = g.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        const w = 1 - Math.max(0, Math.min(1, (pos.getY(i) - base) / Hc));
        pos.setX(i, pos.getX(i) + lean[0] * w); pos.setZ(i, pos.getZ(i) + lean[1] * w);
      }
      g.computeVertexNormals();
    }
    const interior = opts.interior ?? IZ(z);
    wood('wood', g, interior);
    // 鼓磴 drum base + 磉石 plinth stone
    if (!opts.noBase) {
      // r3: smooth 腰鼓 drum (Catmull-Rom profile, 60 segments) in library granite; vertex colour carries the
      // floor-contact grime / damp band (0-6 cm), a lighter foot-worn belly and grime in the column seat.
      const R = r0 * 1.42;
      const st = catmull(drumProfile(d, base), 3);     // r6: shared with the joinery's scribe (hall_frame/drum.js)
      const gs = lathe(st, 60, { x: x + lean[0], z: z + lean[1], capTop: true });
      // r6 (a5-arch#3): the drum + 磉石 granite read as pale terrazzo with big speckle: ~18 % darker (vertex colour, the
      // library granite and its shared texture repeat stay as they are) and the texture at twice the frequency (UV x2
      // on these meshes only) -> speckle half the size
      const tone = (0.95 + 0.1 * r()) * 0.82, warm = (r() - 0.5) * 0.03;
      uvScale(gs, 2);
      const seatY = base - 0.03;
      shade(gs, (px, py) => {
        const foot = 1 - sm(0.0, 0.06, py);                                  // grime / damp at the floor line
        const worn = Math.exp(-(((py - 0.05) / 0.035) ** 2));                 // belly polished by feet and brooms
        const seat = sm(seatY, base, py);                                     // dust in the column seat
        const k = tone * (1 - 0.38 * foot) * (1 + 0.08 * worn) * (1 - 0.16 * seat);
        return [k * (1 + warm + 0.03 * foot), k * (1 + 0.005), k * (1 - warm - 0.07 * foot)];
      });
      B.add(`stone|${interior ? 'int' : 'ext'}`, gs);
      // 磉石: top set ~flush with the floor (3 mm proud, softened arris), tessellated so grime can ring the drum foot
      const s = d > 0.28 ? 0.32 : 0.29, yT = 0.003, n = 12;
      const ph = r() * 20;
      // r3b: stones under wall-embedded columns stop inside the gable / rear wall faces (they poked out of the plinth)
      const xa = Math.max(x - s, -S.GW.outer + 0.015), xb = Math.min(x + s, S.GW.outer - 0.015);
      const za = Math.max(z - s, S.RW.outer + 0.015), zb = z + s;
      const slab = grid(n, n, (u, v) => {
        const px = xa + (xb - xa) * u, pz = za + (zb - za) * v;
        const de = Math.min(px - xa, xb - px, pz - za, zb - pz);             // distance to the outer edge
        const dr = Math.hypot(px - x, pz - z) - R * 0.93;                     // distance from the drum foot
        const ring = Math.exp(-((Math.max(0, dr) / 0.05) ** 2));
        const edge = 1 - sm(0.0, 0.05, de);
        const blot = 0.5 + 0.5 * Math.sin(px * 13.1 + ph) * Math.sin(pz * 11.7 - ph);
        const k = tone * (1 - 0.22 * ring) * (1 - 0.16 * edge) * (0.95 + 0.07 * blot);
        return { p: new V3(px, yT - 0.0025 * sm(0.0, 0.01, -de + 0.01), pz), u: px, v: pz, c: [k * (1 + warm), k, k * (1 - warm - 0.04 * ring)] };
      }, true);
      uvScale(slab, 2);
      B.add(`stone|${interior ? 'int' : 'ext'}`, slab);
      B.add(`stone|${interior ? 'int' : 'ext'}`, uvScale(shade(boxMM(xa, -0.06, za, xb, 0.0005, zb, 0.003, 'x'), () => tone * 0.8), 2));
    }
    out.columns.push({ x, z, r: r0, top, interior, visible: !opts.embedded, drumR: opts.noBase ? 0 : r0 * 1.42, base });
    return g;
  }
  /** timber peg (销) locking a tenon, driven through the column along axis 'x' or 'z', both faces */
  function peg(x, y, z, axis, rr, interior) {
    // r3: a real 馒头 head standing ~9 mm proud of the (tapered) column skin, darker end grain with a lighter rim
    const surf = rr - 0.016;                               // column radius at the head (taper + 卷杀 allowance)
    for (const s of [-1, 1]) {
      const g = lathe([[0.0135, 0], [0.0135, 0.012], [0.0128, 0.0165], [0.0105, 0.0195], [0.006, 0.0213], [0, 0.0218]], 12, { capTop: false });
      shade(g, (px, py) => 0.62 + 0.3 * sm(0.0165, 0.012, py));
      if (axis === 'x') g.rotateZ(-s * Math.PI / 2); else g.rotateX(s * Math.PI / 2);
      g.translate(x + (axis === "x" ? s * (surf - 0.012) : 0), y, z + (axis === "z" ? s * (surf - 0.012) : 0));
      wood('wood', g, interior, { k: [0.72, 0.62, 0.53] });
    }
  }

  // ---------------------------------------------------------------- cambered beam (月梁) along z
  function camberBeam(xc, zs, fn, interior, key = 'wood') {
    const st = [];
    for (const z of zs) {
      const f = fn(z);
      const pts = roundRect(f.w, f.yt - f.yb, f.r ?? 0.022, 3, { bulge: f.bulge ?? 0.007, dig: f.dig ?? 0.005, crown: 0.0001, sideSeg: 4, topSeg: 4 });
      st.push({ c: new V3(xc, (f.yb + f.yt) / 2, z), ax: new V3(1, 0, 0), ay: new V3(0, 1, 0), pts });
    }
    // stations must run toward +z for ax × ay = +z
    if (st[0].c.z > st[st.length - 1].c.z) st.reverse();
    const g = loft(st);
    return wood(key, g, interior);
  }
  const densify = (z0, z1, ends, n = 14) => { // z stations dense near both ends
    const zs = new Set();
    for (let i = 0; i <= n; i++) { const t = i / n; zs.add(+(z0 + (z1 - z0) * (0.5 - 0.5 * Math.cos(Math.PI * t))).toFixed(4)); }
    for (const e of ends) zs.add(+e.toFixed(4));
    return [...zs].sort((a, b) => a - b);
  };

  // ---------------------------------------------------------------- brackets
  /** Song-style 斗: plan sx (x) × sz (z), height h; bottom y0. ears on ±x (beam along z) or ±z. */
  function dou(cx, y0, cz, sx, sz, h, interior, opts = {}) {
    const qi = h * 0.4, ping = h * 0.2, er = h * 0.4;
    const st = [];
    const ks = [0, 0.3, 0.6, 0.85, 1];
    for (const k of ks) {
      const y = y0 + qi * k;
      const s = 0.74 + 0.26 * (1 - (1 - k) * (1 - k));      // concave 欹
      st.push({ y, w: sx * s, d: sz * s });
    }
    st.push({ y: y0 + qi + ping, w: sx, d: sz });
    const stations = st.map((q) => ({ c: new V3(cx, q.y, cz), ax: new V3(1, 0, 0), ay: new V3(0, 0, -1), pts: roundRect(q.w, q.d, 0.008, 2) }));
    // ax × ay = x × -z = +y  ✓
    const parts = [loft(stations)];
    if (!opts.noEars) {
      const slot = opts.slot ?? Math.min(sx, sz) * 0.62;
      if (opts.earsAlong === 'z') { // slot runs along x
        parts.push(boxMM(cx - sx / 2, y0 + qi + ping - 0.002, cz - sz / 2, cx + sx / 2, y0 + h, cz - slot / 2, 0.006, 'x'));
        parts.push(boxMM(cx - sx / 2, y0 + qi + ping - 0.002, cz + slot / 2, cx + sx / 2, y0 + h, cz + sz / 2, 0.006, 'x'));
      } else {
        parts.push(boxMM(cx - sx / 2, y0 + qi + ping - 0.002, cz - sz / 2, cx - slot / 2, y0 + h, cz + sz / 2, 0.006, 'z'));
        parts.push(boxMM(cx + slot / 2, y0 + qi + ping - 0.002, cz - sz / 2, cx + sx / 2, y0 + h, cz + sz / 2, 0.006, 'z'));
      }
    }
    const g = mergeGeometries(parts, false);
    return wood('wood', g, interior);
  }
  /** 栱 arm in the x-y plane (along x), length L, height h, thickness t, 卷杀 at both lower ends */
  function gong(cx, y0, cz, L, h, t, interior) {
    const hl = L / 2;
    const curve = [[0.0, 0.55], [0.035, 0.30], [0.08, 0.12], [0.13, 0.03], [0.17, 0.0]];
    const pts = [];
    for (const [a, ry] of curve) pts.push([-hl + a, h * ry]);
    for (let i = curve.length - 1; i >= 0; i--) pts.push([hl - curve[i][0], h * curve[i][1]]);
    pts.push([hl, h], [-hl, h]);
    const g = extrude(pts, t, 'xy', [cx, y0, cz], { bevel: 0.006 });
    return wood('wood', g, interior);
  }
  /** 梁垫 with 蜂头 roll, profile in the z-y plane. zFace: column face, dir: +1/-1 toward span, length L */
  function liangdian(xc, zFace, dir, yTop, L, h, w, interior) {
    // side profile: straight pad, the tip curls down into a rounded 蜂头 then back up to the beam
    const p = [[-0.03, 0.012], [L - 0.2, 0.012], [L - 0.15, 0.0], [L - 0.095, -0.012], [L - 0.05, -0.006], [L - 0.018, 0.016],
      [L - 0.004, h * 0.42], [L - 0.012, h * 0.68], [L - 0.04, h * 0.84], [L - 0.07, h * 0.92], [L - 0.085, h], [-0.03, h]];
    const pts = p.map(([s, t]) => [zFace + dir * s, yTop - h + t]);
    const parts = [extrude(pts, w, 'zy', [xc, 0, 0], { bevel: 0.008 })];
    // carved volute on both side faces of the tip
    const cz = zFace + dir * (L - 0.06), cy = yTop - h + h * 0.4;
    const band = spiralBand(0, 0, h * 0.36, 1.45, 0.009, 1).map(([a, b]) => [cz + dir * a, cy + b]);
    for (const f of [-1, 1]) parts.push(extrude(band, 0.01, 'zy', [xc + f * (w / 2 + 0.002), 0, 0], { bevel: 0.003, bevelSegments: 1 }));
    // incised line along the pad
    for (const f of [-1, 1]) parts.push(boxMM(xc + f * (w / 2) - 0.003, yTop - h + h * 0.55, Math.min(zFace, zFace + dir * (L - 0.14)), xc + f * (w / 2) + 0.003, yTop - h + h * 0.55 + 0.008, Math.max(zFace, zFace + dir * (L - 0.14)), 0.002, 'z'));
    return wood('wood', mergeGeometries(parts, false), interior);
  }
  /** 蒲鞋头: half-栱 projecting from a column face along z, with a 升 on its tip */
  function puxietou(xc, zFace, dir, y0, interior) {
    const L = 0.26, h = 0.09, t = 0.09;
    const curve = [[L, 0.62], [L - 0.025, 0.36], [L - 0.06, 0.15], [L - 0.10, 0.04], [L - 0.14, 0.0]];
    const p = [[-0.03, 0]];
    for (let i = curve.length - 1; i >= 0; i--) p.push([curve[i][0], h * curve[i][1]]);
    p.push([L, h], [-0.03, h]);
    let pts = p.map(([s, tt]) => [zFace + dir * s, y0 + tt]);
    if (dir < 0) pts.reverse();
    wood('wood', extrude(pts, t, 'zy', [xc, 0, 0], { bevel: 0.006 }), interior);
    dou(xc, y0 + h, zFace + dir * (L - 0.06), 0.12, 0.11, 0.06, interior, { noEars: true });
  }
  /** 驼峰 hump block on a beam, profile in the z-y plane centred at zc */
  function tuofeng(xc, zc, y0, hgt, half, w, interior) {
    const top = 0.135;
    const c = [[half, 0], [half - 0.012, 0.02], [half - 0.035, 0.035], [half - 0.07, 0.07], [half - 0.105, 0.115], [top + 0.04, 0.17], [top + 0.012, hgt * 0.96], [top, hgt]];
    const pts = [];
    for (const [s, t] of c) pts.push([zc + s, y0 + t]);
    for (let i = c.length - 1; i >= 0; i--) pts.push([zc - c[i][0], y0 + c[i][1]]);
    // order: right side bottom->top then left side top->bottom  => need CCW in (z,y): fine, extrude fixes winding
    return wood('wood', extrude(pts.reverse(), w, 'zy', [xc, 0, 0], { bevel: 0.007 }), interior);
  }

  // ---------------------------------------------------------------- carved cloud boards
  function scallop(poly, lobeLen = 0.07, amp = 0.35, closed = true) {
    // replace each edge with a run of outward circular bumps (CCW polygon => outward = right of travel)
    const res = [];
    const n = poly.length;
    for (let i = 0; i < (closed ? n : n - 1); i++) {
      const a = poly[i], b = poly[(i + 1) % n];
      const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy);
      const k = Math.max(1, Math.round(L / lobeLen));
      const nx = dy / L, ny = -dx / L;
      for (let j = 0; j < k; j++) {
        for (let s = 0; s < 6; s++) {
          const t = (j + s / 6) / k, ph = s / 6;
          const bump = Math.sin(Math.PI * ph) ** 0.8 * amp * (L / k);
          res.push([a[0] + dx * t + nx * bump, a[1] + dy * t + ny * bump]);
        }
      }
    }
    return res;
  }
  const circle = (cx, cy, rr, n = 14, rot = 0) => { const p = []; for (let i = 0; i < n; i++) { const a = rot + (i / n) * Math.PI * 2; p.push([cx + rr * Math.cos(a), cy + rr * Math.sin(a)]); } return p; };
  const comma = (cx, cy, rr, rot) => { // tadpole-shaped pierced void: round head, curling tapered tail
    const R2 = [], L2 = [], n = 10;
    const cl = [];
    for (let i = 0; i <= n; i++) { const t = i / n, a = rot + t * 2.0; cl.push([cx + 1.6 * rr * (Math.cos(a) - Math.cos(rot)), cy + 1.6 * rr * (Math.sin(a) - Math.sin(rot))]); }
    for (let i = 0; i <= n; i++) {
      const t = i / n, a = cl[Math.max(0, i - 1)], b = cl[Math.min(n, i + 1)];
      let tx = b[0] - a[0], ty = b[1] - a[1]; const l = Math.hypot(tx, ty) || 1; tx /= l; ty /= l;
      const w = rr * (1 - 0.88 * t);
      R2.push([cl[i][0] + ty * w, cl[i][1] - tx * w]); L2.push([cl[i][0] - ty * w, cl[i][1] + tx * w]);
    }
    const head = [];
    const a0 = Math.atan2(L2[0][1] - cl[0][1], L2[0][0] - cl[0][0]);
    for (let i = 1; i < 8; i++) { const a = a0 + (i / 8) * Math.PI; head.push([cl[0][0] + rr * Math.cos(a), cl[0][1] + rr * Math.sin(a)]); }
    return [...R2, ...L2.reverse(), ...head];
  };
  function spiralBand(cx, cy, r0, turns = 1.6, width = 0.011, dir = 1) {
    const inner = [], outer = [];
    const N = 26;
    for (let i = 0; i <= N; i++) {
      const t = i / N, a = dir * t * turns * Math.PI * 2, rr = r0 * (0.18 + 0.82 * t);
      const c = Math.cos(a), s = Math.sin(a);
      inner.push([cx + (rr - width / 2) * c, cy + (rr - width / 2) * s]);
      outer.push([cx + (rr + width / 2) * c, cy + (rr + width / 2) * s]);
    }
    return outer.concat(inner.reverse());
  }
  /** board in plane x = xc; outline (s=|z| from 0, y); side: +1 front / -1 rear */
  function carvedBoard(xc, side, outline, holes, spirals, thick, interior) {
    const toZ = (p) => [side * p[0], p[1]];
    let ol = outline.map(toZ);
    const shape = new THREE.Shape(ol.map((p) => new THREE.Vector2(p[0], p[1])));
    if (THREE.ShapeUtils.isClockWise(shape.getPoints())) { ol = ol.reverse(); }
    const sh = new THREE.Shape(ol.map((p) => new THREE.Vector2(p[0], p[1])));
    for (const h of holes) {
      let hp = h.map(toZ);
      const path = new THREE.Path(hp.map((p) => new THREE.Vector2(p[0], p[1])));
      sh.holes.push(path);
    }
    const parts = [extrude(sh, thick, 'zy', [xc, 0, 0], { bevel: 0.008, bevelSegments: 2 })];
    // raised scroll relief on both faces
    for (const sp of spirals) {
      const band = spiralBand(sp[0], sp[1], sp[2], sp[3] ?? 1.6, sp[4] ?? 0.012, sp[5] ?? 1).map(toZ);
      for (const f of [-1, 1]) {
        parts.push(extrude(band, 0.014, 'zy', [xc + f * (thick / 2 + 0.003), 0, 0], { bevel: 0.004, bevelSegments: 1 }));
      }
    }
    return wood('wood', mergeGeometries(parts, false), interior, { k: [0.92, 0.88, 0.84] });
  }

  /** cloud board in plane x = xc: union-of-circles silhouette above a flat base, optional purlin cut-out. */
  function cloudBoard(xc, side, o, interior) {
    const N = 84, env = [];
    const topAt = (s2, shrink = 0) => {
      let y = -Infinity;
      for (const [cs, cy, rr0] of o.circles) { const rr = rr0 - shrink; const d = s2 - cs; if (rr > 0 && Math.abs(d) < rr) y = Math.max(y, cy + Math.sqrt(rr * rr - d * d)); }
      return y;
    };
    let sEnd = o.s0;
    if (o.purlin) sEnd = Math.max(o.s0, 0.13);
    for (let i = 0; i <= N; i++) {
      const s2 = o.s1 - (o.s1 - sEnd) * (i / N);
      let y = topAt(s2);
      if (!isFinite(y)) y = o.y0 + 0.02;
      y = Math.min(y, o.cap(s2));
      env.push([s2, Math.max(y, o.y0 + 0.025)]);
    }
    let outline = [[o.s0, o.y0], [o.s1, o.y0], ...env];
    if (o.purlin) {
      const last = env[env.length - 1];
      const a0 = Math.asin(Math.max(-0.95, Math.min(0.95, (last[1] - o.purlin.c) / o.purlin.r)));
      const a1 = -Math.acos(Math.min(0.99, o.s0 / o.purlin.r));
      for (let i = 1; i <= 8; i++) { const a = a0 + (i / 8) * (a1 - a0); outline.push([o.purlin.r * Math.cos(a), o.purlin.c + o.purlin.r * Math.sin(a)]); }
    } else outline.push([o.s0, env[env.length - 1][1]]);
    // dedupe near-coincident points
    outline = outline.filter((p, i, arr) => i === 0 || Math.hypot(p[0] - arr[i - 1][0], p[1] - arr[i - 1][1]) > 0.002);
    const holes = [];
    const spirals = [];
    const reliefs = [];
    o.circles.forEach(([cs, cy, rr], i) => {
      if (rr > 0.06) spirals.push([cs, cy - rr * 0.05, rr * 0.5, 1.55, rr > 0.1 ? 0.012 : 0.009, i % 2 ? -1 : 1]);
      if (o.voids && i > 0 && i < o.circles.length) {
        const [ps, py, pr] = o.circles[i - 1];
        const ms = (cs + ps) / 2, my = Math.min(cy, py) - 0.02;
        if (rr > 0.1 && pr > 0.1) holes.push(comma(ms, my - 0.035, 0.022, Math.atan2(cy - py, cs - ps) - 2.2));
      }
    });
    // a flying crane (仙鹤) in low relief among the clouds
    if (o.crane) {
      const { s: cs0, y: cy0, k } = o.crane;
      const P = (x, y) => [cs0 - x * k, cy0 + y * k];        // flies toward the post (-s)
      const ell = (cx, cy, rx, ry, rot, n = 16) => { const q = []; for (let i = 0; i < n; i++) { const a = (i / n) * Math.PI * 2; const x = rx * Math.cos(a), y = ry * Math.sin(a); q.push(P(cx + x * Math.cos(rot) - y * Math.sin(rot), cy + x * Math.sin(rot) + y * Math.cos(rot))); } return q; };
      // 仙鹤 in flight: slender S-neck, long bill, wings with fingered primaries, legs trailing
      reliefs.push(ell(0.5, 0.005, 0.14, 0.05, 0.1, 20));
      const neck = [[0.38, 0.035], [0.32, 0.06], [0.26, 0.085], [0.21, 0.1], [0.16, 0.118], [0.12, 0.14], [0.09, 0.155]];
      reliefs.push(bandPolygon(neck.map(([x, y]) => P(x, y)), (t) => (0.013 - 0.005 * t) * k));
      reliefs.push(ell(0.07, 0.162, 0.026, 0.019, -0.2, 14));
      reliefs.push([P(0.05, 0.168), P(-0.06, 0.14), P(-0.065, 0.136), P(0.05, 0.152)]);
      const wing = [[0.43, 0.035], [0.46, 0.12], [0.5, 0.21], [0.56, 0.3], [0.63, 0.38], [0.7, 0.44], [0.735, 0.43], [0.71, 0.39], [0.755, 0.39], [0.73, 0.345],
        [0.78, 0.335], [0.75, 0.29], [0.8, 0.27], [0.765, 0.23], [0.81, 0.2], [0.765, 0.17], [0.79, 0.13], [0.735, 0.11], [0.74, 0.07], [0.66, 0.05], [0.58, 0.035]];
      reliefs.push(wing.map(([x, y]) => P(x, y)));
      // covert feathers: a raised inner band along the wing
      reliefs.push(bandPolygon([[0.47, 0.06], [0.52, 0.16], [0.58, 0.24], [0.64, 0.3]].map(([x, y]) => P(x, y)), 0.006 * k));
      const far = [[0.52, -0.01], [0.6, -0.06], [0.68, -0.1], [0.73, -0.115], [0.71, -0.09], [0.75, -0.08], [0.71, -0.06], [0.74, -0.04], [0.66, -0.02]];
      reliefs.push(far.map(([x, y]) => P(x, y)));
      reliefs.push([P(0.62, -0.005), P(0.72, 0.02), P(0.745, 0.005), P(0.73, -0.02), P(0.75, -0.035), P(0.66, -0.035)]);
      for (const dy of [0, -0.022]) reliefs.push(bandPolygon([[0.6, -0.035 + dy], [0.72, -0.07 + dy], [0.86, -0.1 + dy], [0.98, -0.115 + dy]].map(([x, y]) => P(x, y)), 0.0045 * k));
    }
    // inset carved outline following the lobes
    const inner = [];
    for (let i = 0; i <= N; i++) {
      const s2 = o.s1 - o.inset * 1.5 - (o.s1 - o.inset * 1.5 - (sEnd + o.inset)) * (i / N);
      let y = topAt(s2, o.inset);
      if (!isFinite(y)) continue;
      y = Math.min(y, o.cap(s2) - o.inset);
      if (y > o.y0 + o.inset) inner.push([s2, y]);
    }
    if (inner.length > 4) reliefs.push(bandPolygon(inner, 0.0055));
    const toZ = (p) => [side * p[0], p[1]];
    const sh = new THREE.Shape(outline.map(toZ).map((p) => new THREE.Vector2(p[0], p[1])));
    for (const h of holes) sh.holes.push(new THREE.Path(h.map(toZ).map((p) => new THREE.Vector2(p[0], p[1]))));
    const parts = [extrude(sh, o.thick, 'zy', [xc, 0, 0], { bevel: 0.009, bevelSegments: 2 })];
    for (const f of [-1, 1]) {
      for (const sp of spirals) parts.push(extrude(spiralBand(sp[0], sp[1], sp[2], sp[3], sp[4], sp[5]).map(toZ), 0.014, 'zy', [xc + f * (o.thick / 2 + 0.004), 0, 0], { bevel: 0.0035, bevelSegments: 1, curveSegments: 4 }));
      for (const rl of reliefs) parts.push(extrude(rl.map(toZ), 0.014, 'zy', [xc + f * (o.thick / 2 + 0.003), 0, 0], { bevel: 0.003, bevelSegments: 1, curveSegments: 4 }));
    }
    return wood('wood', mergeGeometries(parts, false), interior, { k: [0.93, 0.89, 0.85] });
  }

  // ================================================================ BUILD
  const { colX, rows, ties } = S;
  const xInt = [colX[1], colX[2]];          // ±2.25
  const xGab = [colX[0], colX[3]];          // ±5.85
  const yTopEave = H.purlins.find((p) => p.z === rows.frontEave).y - S.R;     // 3.43
  const yTopStep = H.purlins.find((p) => p.z === rows.frontStep).y - S.R;     // 4.06
  const dE = H.colDiameter.eave, dS = H.colDiameter.step, dG = H.colDiameter.gable;

  yield;   // r6 (CONTRACT 11.9): buildFrame runs as steps, hall_frame.js gives the main thread back between them
  // ---------------- interior 抬梁 frames
  for (const xc of xInt) {
    // r3b: porch columns lean in ~1 cm (feet set out toward the courtyard) + a few mm of random wander; the partition
    // columns only lean in their free direction (z), a little, so the joinery fitted to them stays tight
    // r6: the lean is a deterministic function of the column (drum.js columnLean) so hall_joinery scribes to the real drum
    // position; the r() draws that used to make it are still consumed, so every other random value of the frame is unchanged
    column(xc, rows.frontEave, dE, yTopEave + 0.004, { lean: (r(), r(), columnLean('porch', xc, rows.frontEave)), handled: xc > 0 ? Math.PI : 0, porch: true });
    column(xc, rows.frontStep, dS, yTopStep + 0.004, { interior: true, lean: (r(), columnLean('frontStep', xc, rows.frontStep)), handled: Math.PI / 2 });
    column(xc, rows.rearStep, dS, yTopStep + 0.004, { lean: (r(), columnLean('rearStep', xc, rows.rearStep)) });
    column(xc, rows.rearEave, dE, yTopEave + 0.004, { interior: true, embedded: true });

    // 四界大梁 (扁作 月梁) zr -2.97..2.97
    const bb = H.bigBeam;
    camberBeam(xc, densify(-2.97, 2.97, [-2.9, -2.8, -2.72, -2.62, -2.45, 2.45, 2.62, 2.72, 2.8, 2.9], 22), (z) => {
      const az = Math.abs(z);
      const w = 0.22 - 0.05 * sm(2.3, 2.62, az);
      const yt = bb.top + 0.018 * Math.max(0, 1 - (az / 2.5) ** 2) - 0.012 * sm(2.83, 2.97, az);
      let yb = bb.bottom + 0.045 * Math.max(0, 1 - (az / 2.55) ** 2);
      yb += 0.11 * sm(2.8, 2.97, az);
      return { w, yt, yb, r: 0.024 };
    }, true);
    // 梁垫 + 蜂头 and 蒲鞋头 under both ends (column face at |z| = 2.65)
    for (const s of [1, -1]) {
      const zFace = s * (Math.abs(rows.frontStep) - dS / 2);
      liangdian(xc, zFace, -s, bb.bottom + 0.004, 0.52, 0.125, 0.15, true);
      puxietou(xc, zFace, -s, bb.bottom - 0.125 - 0.06 - 0.09, true);
    }
    // 驼峰 + 坐斗 at zr ±1.4 carrying the 山界梁
    const sj = { bottom: 4.47, top: 4.835 };
    for (const s of [1, -1]) {
      const zc = s * 1.4;
      const yBeam = bb.top + 0.018 * Math.max(0, 1 - (1.4 / 2.5) ** 2);
      const douH = 0.17;
      tuofeng(xc, zc, yBeam - 0.004, sj.bottom - douH - yBeam + 0.004, 0.33, 0.14, true);
      dou(xc, sj.bottom - douH, zc, 0.27, 0.29, douH + 0.006, true, { slot: 0.16 });
      liangdian(xc, s * 1.26, -s, sj.bottom + 0.003, 0.30, 0.08, 0.12, true);
    }
    // 山界梁 zr -1.55..1.55
    camberBeam(xc, densify(-1.55, 1.55, [-1.5, -1.4, -1.32, -1.2, 1.2, 1.32, 1.4, 1.5], 16), (z) => {
      const az = Math.abs(z);
      const w = 0.18 - 0.035 * sm(1.1, 1.3, az);
      const yt = sj.top + 0.012 * Math.max(0, 1 - (az / 1.25) ** 2) - 0.01 * sm(1.45, 1.55, az);
      let yb = sj.bottom + 0.03 * Math.max(0, 1 - (az / 1.3) ** 2);
      yb += 0.07 * sm(1.42, 1.55, az);
      return { w, yt, yb, r: 0.02 };
    }, true);
    // 脊童柱 + 坐斗 + 栱 + 三升 under the 连机 / 脊桁
    const yS = sj.top + 0.012;                       // 山界梁 crown
    const yRidgeBot = H.purlins.find((p) => p.z === 0).y - S.R;   // 5.81
    const lj = 0.08;                                  // 连机 height
    const shengH = 0.06, gongH = 0.09, douH2 = 0.13;
    const yGongTop = yRidgeBot - lj - shengH;         // 5.67
    const yDou = yGongTop - gongH - douH2 + 0.045;    // 斗 bottom (栱 sits in the 斗口)
    // post with a saddle foot (鹰嘴) on the beam
    wood('wood', beam(new V3(xc, yS - 0.03, 0), new V3(xc, yDou + 0.002, 0), 0.18, 0.16, 0.022, new V3(0, 0, 1)), true);
    wood('wood', boxMM(xc - 0.11, yS - 0.02, -0.12, xc + 0.11, yS + 0.05, 0.12, 0.015, 'z'), true);
    dou(xc, yDou, 0, 0.24, 0.22, douH2, true, { slot: 0.085, earsAlong: 'z' });
    gong(xc, yGongTop - gongH, 0, 0.66, gongH, 0.085, true);
    for (const dx of [-0.25, 0, 0.25]) dou(xc + dx, yGongTop - 0.004, 0, 0.11, 0.115, shengH + 0.006, true, { noEars: true });
    // 山雾云 (both sides of the ridge post): cloud-lobe silhouette, inset carved outline, scrolls, pierced voids
    const ys0 = yS + 0.004;
    const pc = H.purlins.find((p) => p.z === 0).y;
    const rafterCap = (s) => S.PYt[0] - S.slope[0] * s - 0.05;
    for (const side of [1, -1]) {
      const C = [[1.07, 0.045, 0.05], [0.98, 0.11, 0.09], [0.84, 0.22, 0.115], [0.66, 0.36, 0.14], [0.47, 0.52, 0.145], [0.29, 0.68, 0.135], [0.15, 0.80, 0.095]]
        .map(([a, b, c]) => [a, ys0 + b, c]);
      cloudBoard(xc, side, { s0: 0.082, s1: 1.12, y0: ys0, circles: C, cap: rafterCap, thick: 0.05, inset: 0.034, voids: true, crane: { s: 0.86, y: ys0 + 0.1, k: 0.5 } }, true);
      // 抱梁云 hugging the ridge purlin
      const yb0 = yGongTop + 0.02;
      const C2 = [[0.40, yb0 + 0.035, 0.055], [0.29, yb0 + 0.1, 0.075], [0.185, yb0 + 0.17, 0.07]];
      cloudBoard(xc, side, { s0: 0.075, s1: 0.455, y0: yb0, circles: C2, cap: (s2) => rafterCap(s2) + 0.02, thick: 0.04, inset: 0.022, purlin: { c: pc, r: 0.128 }, voids: false }, true);
    }
    yield;
  }

  // ---------------- pegs (销) at the tenons of the interior frames
  for (const xc of xInt) {
    const midF = (ties.frontEaveFang[0] + ties.frontEaveFang[1]) / 2, midS = (ties.stepFang[0] + ties.stepFang[1]) / 2;
    peg(xc, midF, rows.frontEave, 'z', dE / 2, false);
    peg(xc, midS, rows.frontStep, 'z', dS / 2, true);
    peg(xc, midS, rows.rearStep, 'z', dS / 2, true);
    for (const zz of [rows.frontStep, rows.rearStep]) peg(xc, (H.bigBeam.bottom + H.bigBeam.top) / 2 + 0.05, zz, 'x', dS / 2, true);
    peg(xc, 3.17, rows.frontEave, 'x', dE / 2, false);           // 轩梁 tenon
  }

  yield;
  // ---------------- porch 轩梁 (front, interior frames) and rear 眉川
  for (const xc of xInt) {
    const z0 = rows.frontStep, z1 = rows.frontEave;     // 2.8 .. 4.2
    const gX = camberBeam(xc, densify(z0 - 0.02, z1 + 0.22, [z1, z1 + 0.13, z1 + 0.18], 14), (z) => {
      const t = Math.min(1, Math.max(0, (z - z0) / (z1 - z0)));
      const w = 0.15 - 0.02 * (1 - sm(0, 0.15, t)) - 0.025 * sm(0.95, 1.1, (z - z0) / (z1 - z0));
      let yb = 3.03 + 0.035 * Math.sin(Math.PI * t);
      let yt = ties.frontEaveFang[1] + 0.02 * Math.sin(Math.PI * t);
      if (z > z1) { const k = sm(z1, z1 + 0.22, z); yb += 0.15 * k; yt -= 0.03 * k; }
      return { w, yt, yb, r: 0.02 };
    }, false);
    // r3b: lantern soot — the porch lantern hangs from the hook at z 3.46: a smoky smudge on the beam's soffit and
    // lower flanks above it, strongest right over the flame, feathering out along the beam
    shade(gX, (px, py, pz) => {
      const d = Math.hypot((pz - 3.46) / 0.32, (px - xc) / 0.2), lo = 1 - sm(3.04, 3.2, py);
      const k = 1 - 0.38 * Math.exp(-d * d) * (0.45 + 0.55 * lo);
      return [k, k * 0.985, k * 0.97];
    });
    liangdian(xc, z0 + dS / 2, 1, 3.03 + 0.003, 0.34, 0.085, 0.12, false);
    // r3: the eave-column end of the 轩梁 gets the same 梁垫 + 蜂头, and both ends a 蒲鞋头 (half-栱 + 升) under the
    // 梁垫, so the column-head junction reads as a carried joint (the 廊枋 plane is taken by the 挂落).
    liangdian(xc, z1 - dE / 2, -1, 3.03 + 0.003, 0.34, 0.085, 0.12, false);
    const yPx = 3.03 + 0.003 - 0.085 - 0.06 - 0.09;
    puxietou(xc, z1 - dE / 2 + 0.004, -1, yPx, false);
    puxietou(xc, z0 + dS / 2 - 0.004, 1, yPx, false);
    peg(xc, 3.18, z0, 'x', dS / 2, false);                 // 轩梁 tenon pegs in the step column
    // rear 眉川 (crescent)
    const r0z = rows.rearEave, r1z = rows.rearStep;     // -4.2 .. -2.8
    camberBeam(xc, densify(r0z, r1z, [], 14), (z) => {
      const t = (z - r0z) / (r1z - r0z);
      const yb = 3.05 + 0.27 * t + 0.07 * Math.sin(Math.PI * t);
      return { w: 0.12, yb, yt: yb + 0.25, r: 0.02, bulge: 0.005 };
    }, true);
    liangdian(xc, r1z - dS / 2, -1, 3.32 + 0.003, 0.3, 0.075, 0.1, true);
  }

  yield;
  // ---------------- 穿斗 gable frames (columns under every purlin, half in the wall)
  const cx0 = S.GW.inner - 0.0;  // exposed face
  for (const xg of xGab) {
    const sgn = Math.sign(xg);
    const xm = sgn * (S.GW.inner + 0.0);     // 穿 centre slightly inside the wall face
    for (const z of H.gableColZ) {
      const pur = H.purlins.find((p) => Math.abs(p.z - z) < 1e-6);
      const top = pur.y - S.R + 0.004;
      const interior = IZ(z) || Math.abs(z) === 2.8 && z < 0;
      column(xg, z, dG, top, { interior, embedded: Math.abs(z) > 4.0 });
    }
    // 穿 (through-ties) — faces 5 cm proud of the plaster
    const ch = (za, zb, y0, y1, interior) => wood('wood', beam(new V3(xm, (y0 + y1) / 2, za), new V3(xm, (y0 + y1) / 2, zb), 0.10, y1 - y0, 0.014), interior);
    ch(-4.2, -2.8, 3.03, 3.31, true); ch(2.8, 4.2, 3.03, 3.31, false);       // 川 level
    ch(-2.8, 2.8, 3.58, 3.86, true);                                          // 步 level
    ch(-1.4, 1.4, 4.40, 4.62, true);                                          // 金 level
    ch(-4.2, 2.8, 2.40, 2.58, true); ch(2.8, 4.2, 2.40, 2.58, false);         // lower tie / porch-door lintel
    // 轩 斗 on the gable 川 (carry the 轩桁 ends)
    for (const zq of [3.0, 3.92]) dou(xm - sgn * 0.0, 3.31, zq, 0.12, 0.12, 0.10, false, { noEars: true });
  }

  yield;
  // ---------------- 枋 ties along x + 连机
  const bays = [[colX[0], colX[1]], [colX[1], colX[2]], [colX[2], colX[3]]];
  const fang = (z, y0, y1, th, interior, ext = 0) => {
    for (const [xa, xb] of bays) wood('wood', beam(new V3(xa - ext * (xa === colX[0]), (y0 + y1) / 2, z), new V3(xb + ext * (xb === colX[3]), (y0 + y1) / 2, z), th, y1 - y0, 0.018, undefined), interior);
  };
  const lianji = (z, y0, y1, th, interior) => {
    for (const [xa, xb] of bays) wood('wood', beam(new V3(xa, (y0 + y1) / 2, z), new V3(xb, (y0 + y1) / 2, z), th, y1 - y0, 0.008), interior);
  };
  fang(rows.frontEave, ties.frontEaveFang[0], ties.frontEaveFang[1], 0.12, false);
  lianji(rows.frontEave, ties.frontEaveFang[1] - 0.002, yTopEave + 0.004, 0.09, false);
  fang(rows.frontStep, ties.stepFang[0], ties.stepFang[1], 0.13, false);
  lianji(rows.frontStep, ties.stepFang[1] - 0.002, yTopStep + 0.004, 0.10, false);
  fang(rows.rearStep, ties.stepFang[0], ties.stepFang[1], 0.13, true);
  lianji(rows.rearStep, ties.stepFang[1] - 0.002, yTopStep + 0.004, 0.10, true);
  fang(rows.rearEave + 0.03, ties.rearEaveFang[0], ties.rearEaveFang[1], 0.12, true);
  lianji(rows.rearEave + 0.03, ties.rearEaveFang[1] - 0.002, yTopEave + 0.004, 0.09, true);
  for (const z of [1.4, -1.4]) lianji(z, 4.83 - 0.08, 4.835, 0.09, true);
  {
    const yRidgeBot = H.purlins.find((p) => p.z === 0).y - S.R;
    lianji(0, yRidgeBot - 0.08, yRidgeBot + 0.004, 0.09, true);
  }
  // 机头: carved cloud-head ends of the hanging 连机 where they meet the frames (金桁 & 脊桁 lines)
  const jiTou = (x0, dir, z, yTop) => {
    const prof = [[0, 0], [0, -0.15], [0.05, -0.156], [0.1, -0.146], [0.138, -0.122], [0.158, -0.098], [0.15, -0.084], [0.13, -0.085], [0.125, -0.1], [0.14, -0.108],
      [0.165, -0.1], [0.19, -0.083], [0.26, -0.079], [0.42, -0.079], [0.42, 0]];
    const pts = prof.map(([u, v]) => [x0 + dir * u, yTop + v]);
    const g = extrude(dir > 0 ? pts : pts.slice().reverse(), 0.092, 'xy', [0, 0, z], { bevel: 0.006 });
    wood('wood', g, true);
  };
  const yRB = H.purlins.find((p) => p.z === 0).y - S.R;
  for (const [z, yTop] of [[1.4, 4.836], [-1.4, 4.836], [0, yRB + 0.005]]) {
    for (const xc of xInt) { const hw = z === 0 ? 0.33 : 0.078; jiTou(xc + hw, 1, z, yTop); jiTou(xc - hw, -1, z, yTop); }
    for (const xg of xGab) jiTou(xg - Math.sign(xg) * 0.13, -Math.sign(xg), z, yTop);
  }

  yield;
  // ---------------- purlins 桁 (round, gable to gable, jointed over the frames, slight sag)
  for (const p of H.purlins) {
    const interior = IZ(p.z) || p.z === -4.2 || Math.abs(p.z) === 2.8;
    for (const [xa0, xb0] of bays) {
      const xa = xa0 === colX[0] ? -S.GW.outer + 0.05 : xa0 + 0.0015;
      const xb = xb0 === colX[3] ? S.GW.outer - 0.05 : xb0 - 0.0015;
      const L = xb - xa;
      const st = [];
      const rr = S.R * (0.985 + 0.03 * r());
      for (let i = 0; i <= 12; i++) {
        const t = i / 12, x = xa + L * t;
        const y = p.y - S.sag(x, p.z);                    // r3b: shared roof sag (spec.js), the roof above follows it
        st.push({ c: new V3(x, y, p.z), ax: new V3(0, 0, -1), ay: new V3(0, 1, 0), pts: circlePts(rr * (1 - 0.01 * Math.sin(Math.PI * t)), 26) });
      }
      // ax × ay = -z × y = +x ✓
      wood('wood', loft(st), interior);
    }
    // the bays are separate logs: a dark hairline seam over each interior frame
    for (const xf of [colX[1], colX[2]]) {
      const g = lathe([[S.R - 0.003, -0.0016], [S.R - 0.003, 0.0016]], 26, { capTop: false });
      g.rotateZ(Math.PI / 2); g.translate(xf, p.y, p.z);
      wood('wood', g, interior, { k: [0.25, 0.2, 0.17] });
    }
  }

  yield;
  // ---------------- porch 弓形轩: 轩桁, curved 轩椽, 轩望砖, closing boards
  const xuan = { zA: 3.0, zB: 3.92, rise: 0.19 };
  const xuanY = 3.31 + 0.10 + 0.075;                   // 轩桁 centre on its 斗
  for (const xc of xInt) for (const zq of [xuan.zA, xuan.zB]) {
    const t = (zq - rows.frontStep) / (rows.frontEave - rows.frontStep);
    const yb = ties.frontEaveFang[1] + 0.02 * Math.sin(Math.PI * t);
    dou(xc, yb - 0.004, zq, 0.13, 0.12, xuanY - 0.075 - yb + 0.006, false, { slot: 0.07, earsAlong: 'z' });
  }
  for (const zq of [xuan.zA, xuan.zB]) {
    for (const [xa0, xb0] of bays) {
      const xa = xa0 === colX[0] ? -S.GW.inner - 0.06 : xa0, xb = xb0 === colX[3] ? S.GW.inner + 0.06 : xb0;
      wood('wood', member(new V3(xa, xuanY, zq), new V3(xb, xuanY, zq), circlePts(0.075, 20)), false);
    }
  }
  out.xuan = { ...xuan, yBase: xuanY + 0.075, zc: (xuan.zA + xuan.zB) / 2, half: (xuan.zB - xuan.zA) / 2 };
  out.yTopEave = yTopEave; out.yTopStep = yTopStep;
  return out;
}

// (r6: catmull moved to drum.js, shared with hall_joinery)
/** r6: scale a geometry's UVs (texture frequency) */
function uvScale(g, k) { const uv = g.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * k, uv.getY(i) * k); uv.needsUpdate = true; return g; }
function circlePts(rr, n) { const p = []; for (let i = 0; i < n; i++) { const a = (i / n) * Math.PI * 2; p.push([rr * Math.cos(a), rr * Math.sin(a)]); } return p; }
