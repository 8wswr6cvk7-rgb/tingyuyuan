// Geometry builders: bark tubes (parallel-transport frames, trunk flare, root buttresses, burls,
// spiral fluting, junction collars, numeric normals, bark UVs), curved leaf cards (3x3 grid: cupped,
// drooping, twisted), willow whip ribbons (tiling strips on gravity curves) — all with crown-bent
// normals, voxel crown occlusion, tint, wind weights and a per-tree phase attribute.
import * as THREE from 'three';
import { noise, clamp, lerp, smoothstep } from '../../core/util.js';
import { BARK_TILE } from './bark_tex.js';
import { cellUV } from './leaf_atlas.js';

class Buf {
  constructor() { this.pos = []; this.nrm = []; this.uv = []; this.idx = []; this.ext = {}; this.n = 0; }
  attr(name, size) { if (!this.ext[name]) this.ext[name] = { size, data: [] }; return this.ext[name].data; }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nrm, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    for (const [k, v] of Object.entries(this.ext)) g.setAttribute(k, new THREE.Float32BufferAttribute(v.data, v.size));
    g.setIndex(this.n > 65535 ? new THREE.Uint32BufferAttribute(this.idx, 1) : new THREE.Uint16BufferAttribute(this.idx, 1));
    g.computeBoundingSphere(); g.computeBoundingBox();
    return g;
  }
}

const D_ = new THREE.Vector3();
const tmp = new THREE.Vector3();
const uvCache = {};
const cuv = (name) => uvCache[name] || (uvCache[name] = cellUV(name));

/** grid crown occlusion -> AO factor (outer leaves ~1, crown core ~0.4) */
function gridAO(grid, x, y, z) {
  if (!grid) return 1;
  const v = grid.field(x, y, z);
  // r3: lit dome over a dark interior — crown core (v ~0.1) ~0.4, shell (v > 0.6) ~0.8-1
  return clamp(0.2 + 0.8 * Math.pow(Math.max(v, 0), 0.62), 0.24, 1);
}
/**
 * Multiple-scattering / screen-space-AO compensation for leaves (>1). The engine's GTAO treats every leaf
 * in front within 0.7 m as a black, 1.4 m thick occluder; real leaves scatter and transmit ~half the light.
 * The expected GTAO darkening grows with the local leaf density, so leaves are lifted by an estimate of it.
 */
export const COMP = { k: 0.06, max: 1.2, on: true };   // r3: weaker lift (it flattened the crown-depth shading)
function gtaoComp(grid, x, y, z) {
  if (!grid || !COMP.on) return 1;
  const rho = 0.6 * grid.sample(x, y, z, 1) + 0.4 * grid.sample(x, y, z, 2);
  return clamp(1 + COMP.k * rho, 1, COMP.max);
}

/**
 * r3b hierarchical wind: the branch a stem belongs to (pivot of its rigid sway). Stems at level >= 2 swing with their
 * level-2 ancestor, level-1 limbs with their own base; the trunk, trunk leaders and roots do not swing (trunk sway only).
 * Returns [px, py, pz, floor(len cm) + phase] or the 'none' code [0, 0, 0, -1].
 */
const NO_BR = [0, 0, 0, -1];
export function branchOf(st) {
  if (!st) return NO_BR;
  if (Array.isArray(st._br)) return st._br;
  let a = st;
  while (a && a.lvl > 2) a = a.parent;
  if (a && a.isLeader && a.lvl === 1 && a.parent && a.parent.lvl === 0) a = null;   // trunk leader = trunk
  if (!a || a.lvl === 0 || a.isRoot || !a.pts?.length) return (st._br = NO_BR);
  const p = a.pts[0], ph = (a.uvOff * 7.31) % 1;
  return (st._br = [p.x, p.y, p.z, Math.min(9000, Math.round(a.len * 100)) + ph * 0.99]);
}

/**
 * Append all renderable stems of a tree into the bark buffer.
 * sp: per-species params { tint:[r,g,b], mix:[moss, lichen], young:[r,g,b], ws (wind weight scale) }
 */
export function appendBark(buf, tree, grid = null, sp = {}) {
  const tb = tree.base;
  const binfo = buf.attr('barkInfo', 3), ww = buf.attr('windWeight', 1), tba = buf.attr('treeBase', 3);
  const btn = buf.attr('barkTint', 3), bmx = buf.attr('barkMix', 2), byg = buf.attr('barkYoung', 3);
  const wbr = buf.attr('windBr', 4), bsc = buf.attr('barkScar', 2);
  const tint0 = sp.tint || [1, 1, 1], mix0 = sp.mix || [0.4, 0.12], young = sp.young || [0.35, 0.29, 0.22], ws = sp.ws ?? 1;
  // r7 (R2): showTwig = a hidden leaf twig of a bare spear limb drawn below minBarkR (leaves3d.js showSpearTwigs)
  const rendered = (st) => !st.noRender && (st.rad[0] >= tree.minBarkR || st.showTwig) && st.pts.length >= 2;
  // r3b: a stem whose leader is not drawn must not end in an open tube (taper it, or cap a cut / broken end)
  const leaderDrawn = new Set();
  for (const st of tree.stems) if (st.isLeader && st.parent && rendered(st)) leaderDrawn.add(st.parent);
  for (const st of tree.stems) {
    if (!rendered(st)) continue;
    const r0 = st.rad[0];
    const deadWood = !!(st.dead || st.parent?.dead);
    const tint = deadWood ? [tint0[0] * 0.92, tint0[1] * 0.9, tint0[2] * 0.88] : tint0;
    const mix = deadWood ? [mix0[0] * 0.25, mix0[1] * 1.6] : mix0;
    const br = branchOf(st);
    const scarCode = st.scarCode || 0;   // packed indices (i1 + 1) + 64 (i2 + 1) into the bark material's wound table
    const step = st.trunk ? 1 : r0 < 0.02 ? 3 : r0 < 0.05 ? 2 : 1;
    const keep = [];
    for (let i = 0; i < st.pts.length; i += step) keep.push(i);
    if (keep[keep.length - 1] !== st.pts.length - 1) keep.push(st.pts.length - 1);
    const sp = { pts: keep.map((i) => st.pts[i]), rad: keep.map((i) => st.rad[i]), cum: keep.map((i) => st.cum[i]) };
    // fix1 (V3c): a stem continued by a LEADER ends ~2.2 r INSIDE the leader's lead-in (walked back along its polyline):
    // the parent's straight end used to poke out of the outer side of the fork bend (plum chevron)
    if (st.hasLeader && !st.broken && sp.pts.length >= 2) {
      const m0 = sp.pts.length - 1, rT = sp.rad[m0];
      let cut = Math.min(2.2 * rT, 0.4 * (sp.cum[m0] - sp.cum[0]));
      while (cut > 1e-4 && sp.pts.length >= 2) {
        const m = sp.pts.length - 1, a = sp.pts[m - 1], b = sp.pts[m], L = a.distanceTo(b);
        if (L > cut + 1e-4 || sp.pts.length === 2) { const k = Math.min(cut, L * 0.9) / Math.max(L, 1e-6); sp.pts[m] = b.clone().lerp(a, k); sp.cum[m] -= k * L; sp.rad[m] = lerp(sp.rad[m], sp.rad[m - 1], k) * 0.88; break; }   // end ring tucked inside the leader
        sp.pts.pop(); sp.rad.pop(); sp.cum.pop(); cut -= L;
      }
    }
    // r3b: a child starts INSIDE its parent (its first ring no longer pokes out of the parent's bark at forks as an open lip)
    let capStart = false;
    if (st.lvl > 0 && st.parent && sp.pts.length >= 2 && !st.isRoot) {
      const T0 = new THREE.Vector3().subVectors(sp.pts[1], sp.pts[0]).normalize();
      const pr = st.parent.radAt ? st.parent.radAt(st.tParent || 0) : r0;
      const back = st.isLeader ? r0 * 0.5 : Math.min(r0 * 1.6, pr * 0.9);
      let Tb = T0, bk = back, rb = sp.rad[0] * 0.9;
      const pp = st.parent.pts;
      if (st.isLeader && pp && pp.length >= 2 && !st.parent.broken) {
        // fix1 (V3c): a LEADER continues its parent through ONE smooth bend: its first ~2.6 r0 (often 2-3 short zigzag
        // segments meeting at up to 62 deg) are replaced by a quadratic Bezier from a point 2.6 r0 back INSIDE the parent
        // (along the parent's end tangent), via the fork point, to the leader at arc length ~2.6 r0 (bend radius >= ~4 r)
        Tb = new THREE.Vector3().subVectors(pp[pp.length - 1], pp[pp.length - 2]).normalize();
        bk = r0 * 2.6;
        const pR = st.parent.rad[st.parent.rad.length - 1] || sp.rad[0];
        rb = pR * 0.97;   // starts just inside the parent's wall, swells past it before the parent's (tucked) end: no step
        const tip = sp.pts[0], c0 = sp.cum[0], n0 = sp.pts.length;
        const Ls = Math.min(r0 * 2.6, (sp.cum[n0 - 1] - c0) * 0.4);
        let j = 1; while (j < n0 - 1 && sp.cum[j] - c0 < Ls) j++;
        const f = clamp((Ls - (sp.cum[j - 1] - c0)) / Math.max(1e-6, sp.cum[j] - sp.cum[j - 1]), 0, 1);
        const B = sp.pts[j - 1].clone().lerp(sp.pts[j], f), rB = lerp(sp.rad[j - 1], sp.rad[j], f);
        const A = tip.clone().addScaledVector(Tb, -bk);
        const nP = [], nR = [], nC = [];
        for (let q = 0; q <= 8; q++) {
          const t = q / 8, u = 1 - t, w0 = u * u, w1 = 2 * t * u, w2 = t * t;
          nP.push(new THREE.Vector3(A.x * w0 + tip.x * w1 + B.x * w2, A.y * w0 + tip.y * w1 + B.y * w2, A.z * w0 + tip.z * w1 + B.z * w2));
          nR.push(t < 0.16 ? lerp(rb, pR * 1.01, t / 0.16) : lerp(pR * 1.01, rB, (t - 0.16) / 0.84)); nC.push(c0 - bk + (bk + Ls) * t);
        }
        const js = f > 0.98 ? j + 1 : j;
        sp.pts = nP.concat(sp.pts.slice(js)); sp.rad = nR.concat(sp.rad.slice(js)); sp.cum = nC.concat(sp.cum.slice(js));
      } else {
        // fix2 (V3a): the hidden root ring (pushed back along -T0 to close the joint) must stay INSIDE the parent. It was
        // placed up to 0.88 of the parent radius behind the axis with 0.9 r0 x collar (1.3) radius, so on a thin leaning
        // trunk (罗汉松 podoB) its far rim and flat cap stuck out of the far side of the bark as a square-ended block.
        const cRoot = 1 + (r0 > 0.1 ? 0.0 : r0 > 0.05 ? 0.1 : 0.3);   // collar factor the ring loop applies at s <= 0
        const fit = fitRoot(st.parent, sp.pts[0], T0, bk, rb * cRoot, leaderDrawn.has(st.parent));
        bk = fit.bk; rb *= fit.k;
        if (bk > 1e-4) { sp.pts.unshift(sp.pts[0].clone().addScaledVector(Tb, -bk)); sp.rad.unshift(rb); sp.cum.unshift(sp.cum[0] - bk); }
        else if (fit.k < 1) sp.rad[0] *= fit.k;   // child as thick as the parent there: shrink its capped first ring
      }
      capStart = true;
    }
    // r6 (a5-detail#11) + fix1: round sharp elbows with fillets (smoothElbows below)
    if (!tree.lowPoly && r0 > 0.012 && sp.pts.length >= 3) smoothElbows(sp);
    const np = sp.pts.length;
    const tr = st.trunk;
    let S = clamp(Math.round(4.5 + r0 * 70), 5, 22);          // never fewer than 5 sides: no flat 'stick' prisms
    if (r0 > 0.03) S = clamp(Math.round(6 + r0 * 110), 8, 26);   // r6: limbs read polygonal at 1 m (a5-detail#11)
    if (tr) S = clamp(S + 12, 16, 40);
    if (tree.lowPoly) S = clamp(Math.round(3 + r0 * 20), 4, 8);
    const kRep = Math.max(1, Math.round(2 * Math.PI * r0 / BARK_TILE.u));
    const Ts = [], Ns = [], Bs = [];
    for (let i = 0; i < np; i++) {
      const a = sp.pts[Math.max(0, i - 1)], b = sp.pts[Math.min(np - 1, i + 1)];
      const T = new THREE.Vector3().subVectors(b, a).normalize();
      let N;
      if (i === 0) N = Math.abs(T.y) < 0.92 ? new THREE.Vector3().crossVectors(T, new THREE.Vector3(0, 1, 0)).normalize() : new THREE.Vector3().crossVectors(T, new THREE.Vector3(1, 0, 0)).normalize();
      else N = Ns[i - 1].clone().addScaledVector(T, -Ns[i - 1].dot(T)).normalize();
      Ts.push(T); Ns.push(N); Bs.push(new THREE.Vector3().crossVectors(T, N).normalize());
    }
    const ring = S + 1;
    const grid3 = new Float32Array(np * ring * 3);
    const hol = tr && tr.hollow ? new Float32Array(np * ring) : null;   // 枯洞: open hollow / split in an old trunk
    const nseed = st.uvOff * 13.1;
    const cut = !!((st.pruned || st.broken || st.capEnd) && sp.rad[np - 1] > 0.006 && !leaderDrawn.has(st));   // blunt end + cap (fix1: capEnd = cut-back pine branchlets)

    for (let i = 0; i < np; i++) {
      const P = sp.pts[i], s = sp.cum[i];
      let r = sp.rad[i];
      if (st.lvl > 0 && !tr && !st.isLeader) r *= 1 + (r0 > 0.1 ? 0.0 : r0 > 0.05 ? 0.1 : 0.3) * Math.exp(-Math.max(0, s) / (r0 * 2.5 + 0.03));   // collar (none on big forks)
      const te = s / Math.max(1e-4, sp.cum[np - 1]);
      if (cut) r *= 1 + 0.12 * smoothstep(0.86, 1.0, te);                 // callus swelling behind a cut / break
      else if (st.spearTip) r *= 1 - 0.5 * smoothstep(0.88, 1.0, te);   // r7 (R2): a clothed spear ends in its twig fork, not a needle
      else if (!leaderDrawn.has(st)) r *= 1 - 0.78 * smoothstep(0.78, 1.0, te);
      for (let j = 0; j <= S; j++) {
        const th = (j % S) / S * Math.PI * 2;
        const c = Math.cos(th), sn = Math.sin(th);
        D_.copy(Ns[i]).multiplyScalar(c).addScaledVector(Bs[i], sn);
        let rr = r;
        if (tr && !tree.lowPoly) {
          const hgt = Math.max(0, s - 0.3);
          if (tr.flare) rr *= 1 + tr.flare * Math.exp(-hgt / (tr.flareH ?? 0.35));
          if (tr.butt) {
            const k = tr.roots || 5;
            const w = Math.pow(Math.max(0, Math.cos(k * th + tr.phase + 0.6 * noise.noise2(th * 2.0, nseed))), 3.0);
            rr *= 1 + tr.butt * w * Math.exp(-hgt / (tr.buttH ?? 0.55));
          }
          if (tr.flute) rr *= 1 + tr.flute * Math.sin((tr.fluteN || 5) * th + (tr.twist || 0) * hgt + 0.7 * noise.noise2(th, hgt * 0.5 + nseed)) * smoothstep(0.0, 0.4, hgt);
          if (tr.bump) rr *= 1 + tr.bump * noise.noise3(D_.x * 1.6 + P.x * 1.3, D_.y * 1.6 + P.y * 1.3 + nseed, D_.z * 1.6 + P.z * 1.3);
          rr *= 1 + 0.025 * noise.noise3(D_.x * 6 + P.x * 5, D_.y * 6 + P.y * 5, D_.z * 6 + P.z * 5 + nseed);   // bark ridges in the silhouette
          if (hol) {
            const H_ = tr.hollow;
            const ha0 = H_.dir ? Math.atan2(H_.dir[0] * Bs[i].x + H_.dir[1] * Bs[i].z, H_.dir[0] * Ns[i].x + H_.dir[1] * Ns[i].z) : H_.a;   // world-facing hollow
            let da = Math.abs(((th - ha0) % 6.2832 + 9.4248) % 6.2832 - 3.1416);
            const wob = H_.w * (1 + 0.35 * noise.noise2(s * 3.1, nseed + 2.0));
            const ha = smoothstep(wob, wob * 0.45, da) * smoothstep(H_.s0, H_.s0 + 0.12, s) * smoothstep(H_.s1, H_.s1 - 0.18, s);
            hol[i * ring + j] = ha; rr *= 1 - H_.d * ha * (0.8 + 0.2 * noise.noise2(th * 4.0, s * 6.0));
          }
        } else if (st.lvl <= 2 && r > 0.04) {
          rr *= 1 + 0.06 * noise.noise3(D_.x * 2 + P.x * 2.5, D_.y * 2 + P.y * 2.5, D_.z * 2 + P.z * 2.5 + nseed);
        }

        const o = (i * ring + j) * 3;
        grid3[o] = P.x + D_.x * rr; grid3[o + 1] = P.y + D_.y * rr; grid3[o + 2] = P.z + D_.z * rr;
      }
    }
    const base0 = buf.n;
    const g = (i, j, out) => { const o = (i * ring + j) * 3; return out.set(grid3[o], grid3[o + 1], grid3[o + 2]); };
    const pA = new THREE.Vector3(), pB = new THREE.Vector3(), dth = new THREE.Vector3(), ds = new THREE.Vector3();
    for (let i = 0; i < np; i++) {
      const P = sp.pts[i], s = sp.cum[i], r = sp.rad[i];
      const age = smoothstep(tree.youngR ? tree.youngR[0] : 0.012, tree.youngR ? tree.youngR[1] : 0.07, r);   // r5: per-species young-bark range
      const ao = Math.max(0.34, tree.barkAO(P) * Math.sqrt(gridAO(grid, P.x, P.y, P.z)));   // wood inside crowns: dim, never black
      const hAbove = P.y - tb.y;
      const moss = clamp(smoothstep(0.05, 0.25, r) * 0.45 + (1 - smoothstep(0.0, 2.2, hAbove)) * 0.55 * smoothstep(0.04, 0.12, r), 0, 1);
      const w = tree.windAt(st, s);
      for (let j = 0; j <= S; j++) {
        const jm = (j + S - 1) % S, jp = (j + 1) % S;
        g(i, jp === 0 && j === S - 1 ? 0 : jp, pA); g(i, jm, pB); dth.subVectors(pA, pB);
        g(Math.min(np - 1, i + 1), j, pA); g(Math.max(0, i - 1), j, pB); ds.subVectors(pA, pB);
        tmp.crossVectors(dth, ds);
        if (tmp.lengthSq() < 1e-12) tmp.copy(Ns[i]).multiplyScalar(Math.cos(j / S * 6.283)).addScaledVector(Bs[i], Math.sin(j / S * 6.283));
        tmp.normalize();
        g(i, j, pA);
        buf.pos.push(pA.x, pA.y, pA.z); buf.nrm.push(tmp.x, tmp.y, tmp.z);
        buf.uv.push(j / S * kRep, s / BARK_TILE.v + st.uvOff);
        const hv = hol ? hol[i * ring + j] : 0;
        binfo.push(deadWood ? 1 : age, ao * (0.8 + 0.2 * smoothstep(-0.6, 0.6, tmp.y)) * (1 - 0.72 * hv), Math.min(1, moss + hv * 0.5)); ww.push(w * ws); tba.push(tb.x, tb.y, tb.z);
        btn.push(tint[0], tint[1], tint[2]); bmx.push(mix[0], mix[1]); byg.push(young[0], young[1], young[2]);
        wbr.push(br[0], br[1], br[2], br[3]); bsc.push(0, scarCode);
      }
    }
    for (let i = 0; i < np - 1; i++) for (let j = 0; j < S; j++) {
      const a = base0 + i * ring + j, b = a + 1, c = a + ring, d = c + 1;
      buf.idx.push(a, b, c, b, d, c);
    }
    buf.n += np * ring;
    if (capStart) { // close the (buried) start ring
      const P = sp.pts[0], T = Ts[0], c0 = buf.n;
      const ao = Math.max(0.34, tree.barkAO(P));
      buf.pos.push(P.x, P.y, P.z); buf.nrm.push(-T.x, -T.y, -T.z); buf.uv.push(0, 0);
      binfo.push(1, ao, 0); ww.push(tree.windAt(st, 0) * ws); tba.push(tb.x, tb.y, tb.z);
      btn.push(tint[0], tint[1], tint[2]); bmx.push(mix[0], mix[1]); byg.push(young[0], young[1], young[2]);
      wbr.push(br[0], br[1], br[2], br[3]); bsc.push(0, scarCode); buf.n++;
      for (let j = 0; j < S; j++) buf.idx.push(c0, base0 + j + 1, base0 + j);
    }
    if (cut) { // pruning cut / snapped end: domed (cut) or splintered (broken) wood face, callus collar = last ring
      const i = np - 1, P = sp.pts[i], T = Ts[i], rEnd = sp.rad[i];
      const ao = Math.max(0.34, tree.barkAO(P) * Math.sqrt(gridAO(grid, P.x, P.y, P.z)));
      const w = tree.windAt(st, sp.cum[i]);
      const c0 = buf.n;
      const emit = (x, y, z, nx, ny, nz, u, v) => {
        buf.pos.push(x, y, z); buf.nrm.push(nx, ny, nz); buf.uv.push(u, v);
        binfo.push(1, ao, 0); ww.push(w * ws); tba.push(tb.x, tb.y, tb.z);
        btn.push(tint[0], tint[1], tint[2]); bmx.push(mix[0], mix[1]); byg.push(young[0], young[1], young[2]);
        wbr.push(br[0], br[1], br[2], br[3]); bsc.push(1, scarCode); buf.n++;
      };
      const dome = st.broken ? rEnd * 0.9 : rEnd * 0.12;
      emit(P.x + T.x * dome, P.y + T.y * dome, P.z + T.z * dome, T.x, T.y, T.z, 0, 0);
      for (let j = 0; j <= S; j++) { // inner ring (wood face) slightly inside the bark ring; broken: splinters
        const o = (i * ring + (j % S)) * 3;
        const sx = grid3[o] - P.x, sy = grid3[o + 1] - P.y, sz = grid3[o + 2] - P.z;
        const k = st.broken ? 0.86 : 0.9;
        const spl = st.broken ? rEnd * (0.2 + 0.9 * Math.abs(noise.noise2(j * 0.9, nseed))) : 0;
        emit(P.x + sx * k + T.x * spl, P.y + sy * k + T.y * spl, P.z + sz * k + T.z * spl, T.x * 0.8 + sx / rEnd * 0.2, T.y * 0.8 + sy / rEnd * 0.2, T.z * 0.8 + sz / rEnd * 0.2, 0.92, j / S * 6.2832);
      }
      for (let j = 0; j < S; j++) buf.idx.push(c0, c0 + 1 + j, c0 + 2 + j);
      const lr = base0 + i * ring;   // collar strip: last bark ring -> inner ring
      for (let j = 0; j < S; j++) { const a = lr + j, b = lr + j + 1, c = c0 + 1 + j, d = c0 + 2 + j; buf.idx.push(a, b, c, b, d, c); }
    }
  }
}

/** splat a tree's leaf area into the crown-occlusion grid */
export function splatLeaves(grid, tree, coverage) {
  for (const lf of tree.leaves) {
    if (lf.added) continue;   // fix2: see trees.js (the grid is identical to fix 1)
    const cov = coverage[lf.cell] ?? 0.3;
    const cx = lf.p.x + lf.ax.x * lf.h * 0.5, cy = lf.p.y + lf.ax.y * lf.h * 0.5, cz = lf.p.z + lf.ax.z * lf.h * 0.5;
    grid.splat(cx, cy, cz, lf.w * lf.h * cov);
  }
  for (const rb of tree.ribbons || []) {
    const cov = coverage[rb.cells[0]] ?? 0.3;
    for (let i = 1; i < rb.pts.length; i++) {
      const a = rb.pts[i - 1], b = rb.pts[i];
      grid.splat((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2, a.distanceTo(b) * rb.width * cov);
    }
  }
}

const UPV = new THREE.Vector3(0, 1, 0);
const _ea = new THREE.Vector3(), _eb = new THREE.Vector3();
/** r6: rounds the sharp bends of a stem polyline (sp = { pts, rad, cum }, in place) */
// fix1 (V3c): FILLETED elbows. r6 h8 inserted Catmull-Rom points but kept the corner point itself, so where a short
// segment met a sharp turn (the plum leader fork: 1.5 r0 lead-in) the bend radius stayed ~ the tube radius and the tube
// creased into a chevron. Now each corner > ~8 deg is replaced by a quadratic Bezier fillet of radius >= ~4 x the stem
// radius (limited by half of each adjacent segment and by a corner offset of <= 0.45 r, so children stay inside the bark).
/**
 * fix2 (V3a): how far a child's hidden root ring may be pushed back into its parent. The ring (centre P0 - bk T0, radius
 * rbE, plane normal to T0) is tested at 12 points against the parent's polyline (nearest segment, the drawn radius with
 * its tip taper) with a margin for bark relief; returns the largest of bk x {1, .75, .5, .25, 0} that fits, else the
 * best one plus a ring scale k that fits.
 */
const _fx = new THREE.Vector3(), _fn = new THREE.Vector3(), _fb = new THREE.Vector3(), _fc = new THREE.Vector3(), _fd = new THREE.Vector3();
function fitRoot(parent, P0, T0, back, rbE, noTaper) {
  const pp = parent && parent.pts, pr = parent && parent.rad;
  if (!pp || !pr || pp.length < 2 || !(back > 0) || !(rbE > 0)) return { bk: back, k: 1 };
  const n = pp.length, cum = parent.cum, L = parent.len || 1;
  let segR = 1;
  const segD = (X, i) => {   // distance from X to segment i and the parent's drawn radius at the nearest point
    const A = pp[i], B = pp[i + 1];
    _fd.subVectors(B, A); const l2 = Math.max(1e-10, _fd.lengthSq());
    const u = clamp(_fc.subVectors(X, A).dot(_fd) / l2, 0, 1);
    const d = _fc.copy(A).addScaledVector(_fd, u).distanceTo(X);
    let r = lerp(pr[i], pr[i + 1], u);
    if (!noTaper && !parent.trunk && cum && cum.length === n) r *= 1 - 0.78 * smoothstep(0.78, 1.0, lerp(cum[i], cum[i + 1], u) / L);
    segR = Math.max(1e-4, r);
    return d;
  };
  let iB = 0, dB = 1e9;
  for (let i = 0; i < n - 1; i++) { const d = segD(P0, i); if (d < dB) { dB = d; iB = i; } }
  const i0 = Math.max(0, iB - 3), i1 = Math.min(n - 2, iB + 3);
  const bump = parent.trunk ? (parent.trunk.bump || 0) : 0;
  const m = parent.trunk ? 0.9 - 0.6 * bump - 0.03 : 0.86;
  if (Math.abs(T0.y) < 0.92) _fn.crossVectors(T0, _fx.set(0, 1, 0)).normalize(); else _fn.crossVectors(T0, _fx.set(1, 0, 0)).normalize();
  _fb.crossVectors(T0, _fn).normalize();
  const ratio = (bk, rr) => {
    let worst = 0;
    for (let j = 0; j < 12; j++) {
      const th = j / 12 * Math.PI * 2;
      const X = _fx.copy(P0).addScaledVector(T0, -bk).addScaledVector(_fn, Math.cos(th) * rr).addScaledVector(_fb, Math.sin(th) * rr);
      let best = 1e9;
      for (let i = i0; i <= i1; i++) { const d = segD(X, i); best = Math.min(best, d / segR); }
      worst = Math.max(worst, best);
    }
    return worst;
  };
  let bestBk = back, bestQ = 1e9;
  for (const f of [1, 0.75, 0.5, 0.25, 0]) {
    const q = ratio(back * f, rbE);
    if (q <= m) return { bk: back * f, k: 1 };
    if (q < bestQ) { bestQ = q; bestBk = back * f; }
  }
  for (const k of [0.85, 0.7, 0.55, 0.4]) if (ratio(bestBk, rbE * k) <= m) return { bk: bestBk, k };
  return { bk: bestBk, k: 0.3 };
}

function smoothElbows(sp) {
  const P = sp.pts, R = sp.rad, C = sp.cum, n = P.length;
  if (n < 3) return;
  const nP = [P[0]], nR = [R[0]], nC = [C[0]];
  let any = false;
  for (let i = 1; i < n - 1; i++) {
    _ea.subVectors(P[i], P[i - 1]); _eb.subVectors(P[i + 1], P[i]);
    const la = _ea.length(), lb = _eb.length();
    const b = la > 1e-5 && lb > 1e-5 ? Math.acos(clamp(_ea.dot(_eb) / (la * lb), -1, 1)) : 0;
    if (b < 0.14) { nP.push(P[i]); nR.push(R[i]); nC.push(C[i]); continue; }
    _ea.divideScalar(la); _eb.divideScalar(lb);
    const r = R[i], sh = Math.sin(b / 2);
    const d = Math.min(4 * r * Math.tan(b / 2), 0.9 * r / Math.max(sh, 1e-3), 0.48 * la, 0.48 * lb);
    if (d < 1e-4) { nP.push(P[i]); nR.push(R[i]); nC.push(C[i]); continue; }
    any = true;
    const k = clamp(Math.ceil(b / 0.09), 2, 8);
    const ax = P[i].x - _ea.x * d, ay = P[i].y - _ea.y * d, az = P[i].z - _ea.z * d;
    const cx = P[i].x + _eb.x * d, cy = P[i].y + _eb.y * d, cz = P[i].z + _eb.z * d;
    const rA = R[i] + (R[i - 1] - R[i]) * d / la, rC = R[i] + (R[i + 1] - R[i]) * d / lb;
    for (let q = 0; q <= k; q++) {
      const t = q / k, u = 1 - t, w0 = u * u, w1 = 2 * t * u, w2 = t * t;
      nP.push(new THREE.Vector3(ax * w0 + P[i].x * w1 + cx * w2, ay * w0 + P[i].y * w1 + cy * w2, az * w0 + P[i].z * w1 + cz * w2));
      nR.push(t < 0.5 ? rA + (R[i] - rA) * t * 2 : R[i] + (rC - R[i]) * (t - 0.5) * 2);
      nC.push(C[i] + (t - 0.5) * 2 * d);
    }
  }
  nP.push(P[n - 1]); nR.push(R[n - 1]); nC.push(C[n - 1]);
  if (!any) return;
  sp.pts = nP; sp.rad = nR; sp.cum = nC;
}
/**
 * Append leaf cards (+ ribbons) of a tree into the leaf buffer.
 * sp: per-species params { param:[translucency, underside, roughness, wet sheen], color (albedo factor), ws }
 */
export function appendLeaves(buf, tree, grid = null, sp = {}) {
  const tb = tree.base;
  const col = buf.attr('color', 3), lao = buf.attr('leafAO', 1), ww = buf.attr('windWeight', 1), tba = buf.attr('treeBase', 3);
  const lpa = buf.attr('leafParam', 4), cc = buf.attr('cardC', 4), wbr = buf.attr('windBr', 4);
  let curBr = NO_BR;
  const prm = sp.param || [0.55, 0.16, 0.55, 1], kc = sp.color ?? 1, ws = sp.ws ?? 1;
  let cardC = [0, 0, 0, -1];   // far-LOD card centre + rank (rank < 0: never thinned)
  const cN = new THREE.Vector3(), n = new THREE.Vector3(), b = new THREE.Vector3(), bn = new THREE.Vector3(), bb = new THREE.Vector3(), nn = new THREE.Vector3(), q = new THREE.Vector3(), vn = new THREE.Vector3();
  const push = (x, y, z, nx, ny, nz, u, v, w, ao, tint) => {
    buf.pos.push(x, y, z); buf.nrm.push(nx, ny, nz); buf.uv.push(u, v);
    col.push(tint[0] * kc, tint[1] * kc, tint[2] * kc); lao.push(ao); ww.push(w * ws); tba.push(tb.x, tb.y, tb.z); buf.n++;
    lpa.push(prm[0], prm[1], prm[2], prm[3]);
    cc.push(cardC[0], cardC[1], cardC[2], cardC[3]);
    wbr.push(curBr[0], curBr[1], curBr[2], curBr[3]);
  };
  let lodSeed = Math.floor((tb.x * 73.1 + tb.z * 19.7) * 101) >>> 0;
  const rank = () => { lodSeed = (lodSeed * 1664525 + 1013904223) >>> 0; return lodSeed / 4294967296; };
  const hueVar = tree.hueVar ?? 0.06;
  for (const lf of tree.leaves) {
    const uv = cuv(lf.cell);
    tree.leafNormal(lf, cN);
    n.copy(lf.n); b.copy(lf.b);
    if (n.dot(cN) < 0) { n.negate(); b.negate(); }
    const bend = lf.bend ?? tree.bend;
    bn.copy(n).multiplyScalar(1 - bend).addScaledVector(cN, bend).normalize();
    const aoT = lf.pad || lf.ao != null ? tree.leafAO(lf) : 1;      // pads / explicit (background) only; crowns use the voxel field
    const orient = 0.6 + 0.4 * smoothstep(-0.8, 0.45, cN.y);   // downward-facing crown parts (underside) darker
    const w0 = (lf.wind ?? (lf.stem ? tree.windAt(lf.stem, lf.t * lf.stem.len) : 0.5)) + 0.04;
    const w1 = w0 + 0.12;
    // tint: per card (species) x branch-scale hue drift (low-frequency noise in space)
    curBr = sp.noLod ? NO_BR : branchOf(lf.stem);
    const t0 = lf.deadTint || lf.tint || [1, 1, 1];
    const hn = noise.noise3(lf.p.x * 0.55 + tb.x, lf.p.y * 0.55, lf.p.z * 0.55 + tb.z) * hueVar;
    const vn2 = 1 + noise.noise3(lf.p.x * 0.9 - 7.1, lf.p.y * 0.9 + 3.3, lf.p.z * 0.9) * hueVar * 0.8;
    const tint = [t0[0] * (1 + hn) * vn2, t0[1] * vn2, t0[2] * (1 - hn * 0.7) * vn2];
    const H = lf.h, Wd = lf.w, P = lf.p, A = lf.ax;
    const cup = (lf.cup ?? 0.1) * Wd, droop = lf.droop * H, twist = lf.twist ?? 0;
    const u0 = lf.flip ? uv.u1 : uv.u0, u1 = lf.flip ? uv.u0 : uv.u1;
    const base0 = buf.n;
    cardC = sp.noLod ? [0, 0, 0, -1] : [P.x + A.x * H * 0.5, P.y + A.y * H * 0.5 - droop * 0.25, P.z + A.z * H * 0.5, rank() * 0.999];
    if (lf.tl && cardC[3] >= 0) { cardC[3] += 1; lf.cardC = cardC.slice(); lf.cN = cN.clone(); lf.nF = n.clone(); lf.bF = b.clone(); lf.aoC = clamp(gridAO(grid, cardC[0], cardC[1], cardC[2]) * orient, 0.16, 1);
      // fix1 (I8): a cloud pad's own needles fill the 0.3 m occlusion voxels, so the grid called the sky-facing pad TOP as
      // occluded as its core (pads read as black velvet domes from above): pad foliage takes its sky exposure from the
      // pad ellipsoid normal (top ~0.95, flanks ~0.7, underside ~0.45, x the pad's tier factor) when that is higher
      if (lf.pad) lf.aoC = clamp(Math.max(lf.aoC, (0.45 + 0.5 * smoothstep(-0.5, 0.8, cN.y)) * (lf.pad.aoMul ?? 1)), 0.16, 1);
    }   // r3b: true leaves near the camera
    if (lf.tl && sp.tlSkip) continue;   // r6: the card's true leaves replace it at every distance: no card geometry
    for (let j = 0; j < 3; j++) {
      const v = j / 2, s = v * H, tw = twist * v;
      const ct = Math.cos(tw), st = Math.sin(tw);
      bb.copy(b).multiplyScalar(ct).addScaledVector(n, st);
      nn.copy(n).multiplyScalar(ct).addScaledVector(b, -st);
      for (let i = 0; i < 3; i++) {
        const u = i / 2, xo = (u - 0.5) * Wd, cu = (1 - (2 * u - 1) * (2 * u - 1));
        q.copy(P).addScaledVector(A, s).addScaledVector(bb, xo).addScaledVector(nn, cup * cu * (0.4 + 0.6 * v));
        q.y -= droop * v * v;
        vn.copy(bn).addScaledVector(bb, -(2 * u - 1) * 0.3 * Math.sign(cup || 1)).normalize();
        const ao = (lf.pad ? clamp(Math.sqrt(gridAO(grid, q.x, q.y, q.z)) * aoT, 0.3, 1)   // pads: their own lobe AO already darkens the underside
          : clamp(gridAO(grid, q.x, q.y, q.z) * aoT * orient, 0.16, 1)) * gtaoComp(grid, q.x, q.y, q.z);
        push(q.x, q.y, q.z, vn.x, vn.y, vn.z, lerp(u0, u1, u), lerp(uv.vb, uv.vt, v), lerp(w0, w1, v), ao, tint);
      }
    }
    for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) {
      const a = base0 + j * 3 + i, c = a + 1, d = a + 3, e = a + 4;
      buf.idx.push(a, c, e, a, e, d);
    }
  }
  cardC = [0, 0, 0, -1]; curBr = NO_BR;
  // willow whips: twisted ribbons on gravity curves. Points are uniformly spaced, rb.perRep points per strip
  // repeat; at each repeat boundary the vertex pair is duplicated (v = 1 closes, v = 0 opens the next strip).
  for (const rb of sp.tlSkip ? [] : tree.ribbons || []) {   // r6: willow whips are true-leaf shoots (leaves3d.js)
    const pts = rb.pts, np = pts.length, m = rb.perRep, step = rb.repeat / m;
    const out = rb.out, tint = rb.tint || [1, 1, 1];
    const total = (np - 1) * step;
    const T = new THREE.Vector3(), S = new THREE.Vector3(), N = new THREE.Vector3(), Sx = new THREE.Vector3();
    let cell = rb.cells[rb.cellOff % rb.cells.length], prevL = -1, prevR = -1;
    for (let i = 0; i < np; i++) {
      const sNow = i * step;
      T.subVectors(pts[Math.min(np - 1, i + 1)], pts[Math.max(0, i - 1)]).normalize();
      S.crossVectors(T, out); if (S.lengthSq() < 1e-6) S.set(1, 0, 0); S.normalize();
      N.crossVectors(S, T).normalize();
      const ang = rb.twist0 + rb.twist * sNow;
      Sx.copy(S).multiplyScalar(Math.cos(ang)).addScaledVector(N, Math.sin(ang));
      const fw = lerp(rb.width, rb.width * 0.5, smoothstep(0.55, 1.0, sNow / total)) * (0.35 + 0.65 * smoothstep(0.0, 0.3, sNow));
      const wgt = rb.w0 + rb.wk * Math.pow(sNow, 1.25);
      const ao = clamp(gridAO(grid, pts[i].x, pts[i].y, pts[i].z) * (rb.ao ?? 1), 0.12, 1) * gtaoComp(grid, pts[i].x, pts[i].y, pts[i].z);
      cN.copy(out).multiplyScalar(0.75).addScaledVector(UPV, 0.2).addScaledVector(N, 0.25).normalize();
      const emit = (vv) => {
        const uvC = cuv(cell), V = lerp(uvC.vt, uvC.vb, vv), p = pts[i];
        const L = buf.n; push(p.x - Sx.x * fw * 0.5, p.y - Sx.y * fw * 0.5, p.z - Sx.z * fw * 0.5, cN.x, cN.y, cN.z, uvC.u0, V, wgt, ao, tint);
        const R = buf.n; push(p.x + Sx.x * fw * 0.5, p.y + Sx.y * fw * 0.5, p.z + Sx.z * fw * 0.5, cN.x, cN.y, cN.z, uvC.u1, V, wgt, ao, tint);
        return [L, R];
      };
      const f = i % m;
      if (i === 0) { [prevL, prevR] = emit(0); continue; }
      const [L, R] = emit(f === 0 ? 1 : f / m);
      buf.idx.push(prevL, prevR, R, prevL, R, L);
      prevL = L; prevR = R;
      if (f === 0) { cell = rb.cells[(Math.floor(i / m) + rb.cellOff) % rb.cells.length]; [prevL, prevR] = emit(0); }
    }
  }
}

export { Buf, gridAO, gtaoComp };
