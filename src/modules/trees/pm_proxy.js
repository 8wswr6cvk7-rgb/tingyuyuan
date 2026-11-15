// trees/pm_proxy.js — path-tracing proxy of the true leaves (r6). Spec: trees/LEAVES_r6.md.
// The tracer (core/fx/photomode) flattens RAW geometry; the r6 leaves are shaped in the vertex shader from packed
// instances (tree_mats.js 'true leaves (r6)'). mesh.userData.pmProxy(cams) on the carrier mesh 'leaves_true_pm' returns
// ONE world-space BufferGeometry of the leaves the photo / film cameras see, built with the SAME LOD rules as the live
// view (same leaves: per-leaf band, sub-pixel thinning by rank with area compensation, twig width fade), frozen pose
// (no wind / flutter), drops left out:
//   blades / needle fans / litter   d < 3 m: 5 x 4 shaped blade (fold, curl, cup, twist, rolled margins)
//                                   3 .. 15 m: 3 x 4 shaped blade        > 15 m: flat leaf-shaped quad (4 vertices)
//   twigs                           4-sided tapered tube (8 vertices) while their projected width is >= 0.25 px
// Vertex attributes: position / normal (world, final), uv (blade atlas = the material's map), tangent (xyz, w =
// handedness), tlB / tlC / tlD (the instance's packed bytes: kind, cell, rank | tint / 3, crown AO | param, tree, wind)
// and tlPM = 1 (the live shader then uses position / normal / uv as they are: the capture pass sees the same material
// values as the live view). Budget: if the cameras would get more than maxVerts vertices, the thinning threshold P0 is
// raised (area-compensated: fewer, larger leaves far away) until it fits.
import * as THREE from 'three';
import { TL_U } from './tree_mats.js';
import { TL_WORDS } from './leaves3d.js';

const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

export function makeLeafProxy(ctx, TLS, o = {}) {
  const maxVerts = o.maxVerts ?? 6e6;
  const fn = (cams, opts = {}) => {
    if (!cams || !cams.length) return null;
    const t0 = performance.now();
    const res = build(TLS, cams, { maxVerts: opts.maxVerts ?? maxVerts, countOnly: !!opts.countOnly, heightPx: opts.heightPx });
    res.stats.ms = Math.round(performance.now() - t0);
    fn.lastStats = res.stats;
    if (opts.countOnly) return res.stats;
    return res.geometry ? { geometry: res.geometry } : { hide: true };
  };
  return fn;
}

const NEAR5 = 3, NEAR3 = 15;   // m: 5 x 4 shaped / 3 x 4 shaped / quad
function build(TLS, cams, o) {
  // r6 g7: the instances are 64-byte records in TLS.data (16 u32 words: 0-3 tlP f32 | 4 tlB u8x4 | 5 tlA | 6 tlS | 7 tlC |
  // 8-9 tlQ i16x4 | 10 tlD u8x4 | 12-15 tlBr) grouped in 2.5 m blocks (twigs at [start, start + nTw), leaves at
  // [lStart, lStart + nL)); drops live in blocks of their own and are left out
  const { F, B8, I16 } = TLS.data, W = TL_WORDS;
  const kindOf = (gi) => B8[(gi * W + 4) * 4] >> 6;
  const camP = [], fr = [];
  const m = new THREE.Matrix4();
  for (const c of cams) {
    c.updateMatrixWorld(); if (c.matrixWorldInverse) c.matrixWorldInverse.copy(c.matrixWorld).invert();
    camP.push(c.getWorldPosition(new THREE.Vector3()));
    m.multiplyMatrices(c.projectionMatrix, c.matrixWorldInverse);
    fr.push(new THREE.Frustum().setFromProjectionMatrix(m));
  }
  const lod = TL_U.uTLlod.value, lod2 = TL_U.uTLlod2.value;
  // metres per pixel per metre: the photo / film render height when the caller passes it (opts.heightPx, with the
  // first camera's own lens), else the live view's (the live canvas may be smaller than the film frame)
  const p5 = cams[0].projectionMatrix?.elements?.[5];
  const pxK0 = o.heightPx > 0 && p5 > 0 ? 2 / (p5 * o.heightPx) : lod.z;
  const B1 = lod.y, m1 = lod2.y, fMin = lod2.w;
  let P0 = lod.w;
  // ---------------------------------------------------------------- pass 1: visible instances + per-leaf distance
  const sel = [];   // per block: { idx: Int32Array (global record index), d: Float32Array, n }
  const sph = new THREE.Sphere(), _v = new THREE.Vector3();
  let nVis = 0;
  for (const bl of TLS.blocks) {
    sph.set(bl.c, bl.r);
    const cs = [];
    for (let k = 0; k < fr.length; k++) if (fr[k].intersectsSphere(sph)) cs.push(k);
    if (!cs.length) continue;
    const n = bl.nTw + bl.nL;
    const idx = new Int32Array(n), dd = new Float32Array(n); let k = 0;
    for (let e = 0; e < n; e++) {
      const gi = e < bl.nTw ? bl.start + e : bl.lStart + (e - bl.nTw);
      const w = gi * W, x = F[w], y = F[w + 1], z = F[w + 2], L = F[w + 3];
      _v.set(x, y, z); sph.set(_v, L * 1.8 + 0.05);
      let inF = false;
      for (const c of cs) if (fr[c].intersectsSphere(sph)) { inF = true; break; }
      if (!inF) continue;
      let d = 1e9; for (const c of cs) d = Math.min(d, Math.hypot(x - camP[c].x, y - camP[c].y, z - camP[c].z));
      idx[k] = gi; dd[k] = d; k++;
    }
    if (k) { sel.push({ idx, d: dd, n: k }); nVis += k; }
  }
  // per-leaf scale (live tlInit) for a given P0
  const scaleOf = (gi, d, p0) => {
    const kind = kindOf(gi), w = gi * W;
    const pxK = Math.max(d, 0.05) * pxK0;
    if (kind === 1) {
      const a = (w + 5) * 4, wpx = Math.max(B8[a], B8[a + 1]) / 255 * 0.012 / pxK;
      return smooth(0.25, 0.6, wpx) * (1 - smooth(B1 - 3, B1 - 0.5, d));
    }
    const bgK = (B8[(w + 4) * 4 + 3] & 2) ? Math.min(1, Math.max(0.3, 1600 / Math.max(d * d, 1))) : 1;   // fix1: background-grove sprigs beyond ~40 m (as the live shader): fewer, larger (area kept) for the tracer's vertex budget
    if (!(p0 > 0) && bgK >= 1) return 1;
    const px = F[w + 3] / pxK;
    const f = Math.min(1, p0 > 0 ? Math.max(fMin, px * px / (p0 * p0)) : 1, bgK);
    if (f >= 0.999) return 1;
    const rk = (B8[(w + 4) * 4 + 2] + 0.5) / 256;
    return (1 / Math.sqrt(f)) * (1 - smooth(f, f + 0.05, rk));
  };
  const vertsOf = (kind, d) => (kind === 1 ? 8 : d < NEAR5 ? 20 : d < NEAR3 ? 12 : 4);
  const count = (p0) => {
    let V = 0, I = 0;
    for (const s of sel) for (let k = 0; k < s.n; k++) { const gi = s.idx[k], d = s.d[k]; if (scaleOf(gi, d, p0) <= 1e-3) continue; const kind = kindOf(gi); const v = vertsOf(kind, d); V += v; I += kind === 1 ? 24 : v === 20 ? 72 : v === 12 ? 36 : 6; }
    return { V, I };
  };
  let cnt = count(P0), iter = 0;
  const P0live = P0;
  while (cnt.V > o.maxVerts && iter < 6) { P0 = (P0 > 0 ? P0 : 1) * Math.max(1.08, Math.sqrt(cnt.V / o.maxVerts) * 1.04); cnt = count(P0); iter++; }
  const stats = { cams: cams.length, visible: nVis, verts: cnt.V, tris: cnt.I / 3, P0live, P0, pxK: +pxK0.toExponential(3), iterations: iter, leaves: 0, quads: 0, shaped: 0, twigs: 0 };
  if (o.countOnly || !cnt.V) return { geometry: null, stats };
  // ---------------------------------------------------------------- pass 2: emit
  const V = cnt.V;
  const pos = new Float32Array(V * 3), nrm = new Float32Array(V * 3), uv = new Float32Array(V * 2), tan = new Float32Array(V * 4);
  const aB = new Uint8Array(V * 4), aC = new Uint8Array(V * 4), aD = new Uint8Array(V * 4), aPM = new Uint8Array(V).fill(1);
  const index = new Uint32Array(cnt.I);
  let vo = 0, io = 0;
  const R = new Float32Array(9);
  const cells = TL_U.uTLcell.value, tw = TL_U.uTwigUV.value, crowns = TL_U.uTLcrown.value;
  const needleUp = TL_U.uTLneedle.value > 0.5;   // fix1: the optional sky-bent pad-needle normal (off by default)
  const lp = [0, 0, 0], la = [0, 0, 0], lb = [0, 0, 0], lc = [0, 0, 0];
  for (const s of sel) {
    for (let k = 0; k < s.n; k++) {
      const gi = s.idx[k], d = s.d[k], w = gi * W;
      const sw = scaleOf(gi, d, P0);
      if (sw <= 1e-3) continue;
      const oB = (w + 4) * 4, oA = (w + 5) * 4, oS = (w + 6) * 4, oC = (w + 7) * 4, oQ = (w + 8) * 2, oD = (w + 10) * 4;
      const kind = B8[oB] >> 6;
      // rotation from the snorm16 quaternion
      let qx = I16[oQ] / 32767, qy = I16[oQ + 1] / 32767, qz = I16[oQ + 2] / 32767, qw = I16[oQ + 3] / 32767;
      const ql = Math.hypot(qx, qy, qz, qw) || 1; qx /= ql; qy /= ql; qz /= ql; qw /= ql;
      const x2 = qx + qx, y2 = qy + qy, z2 = qz + qz, xx = qx * x2, xy = qx * y2, xz = qx * z2, yy = qy * y2, yz = qy * z2, zz = qz * z2, wx = qw * x2, wy = qw * y2, wz = qw * z2;
      R[0] = 1 - (yy + zz); R[1] = xy + wz; R[2] = xz - wy; R[3] = xy - wz; R[4] = 1 - (xx + zz); R[5] = yz + wx; R[6] = xz + wy; R[7] = yz - wx; R[8] = 1 - (xx + yy);
      const ox = F[w], oy = F[w + 1], oz = F[w + 2], L = F[w + 3];
      const v0 = vo;
      // fix1 (I8): pad needles (flag bit 0) get the live shader's sky-bent, unflipped shading normal
      const nb = needleUp && kind === 0 && (B8[oB + 3] & 1);
      let ux = 0, uy = 1, uz = 0;
      if (nb) {
        const cr = crowns[B8[oD + 1]];
        let ex = ox - cr.x, ey = Math.max(oy - cr.y, 0) * 0.5 + 1e-3, ez = oz - cr.z; const el = Math.hypot(ex, ey, ez) || 1;
        ux = ex / el * 0.45; uy = ey / el * 0.45 + 1; uz = ez / el * 0.45; const ul = Math.hypot(ux, uy, uz); ux /= ul; uy /= ul; uz /= ul;
      }
      const put = (lx, ly, lz, nx, ny, nz, u_, v_, tx, ty, tz, tws) => {
        const p = vo * 3;
        pos[p] = ox + R[0] * lx + R[3] * ly + R[6] * lz; pos[p + 1] = oy + R[1] * lx + R[4] * ly + R[7] * lz; pos[p + 2] = oz + R[2] * lx + R[5] * ly + R[8] * lz;
        const wnx = R[0] * nx + R[3] * ny + R[6] * nz, wny = R[1] * nx + R[4] * ny + R[7] * nz, wnz = R[2] * nx + R[5] * ny + R[8] * nz;
        const nl = Math.hypot(wnx, wny, wnz) || 1; nrm[p] = wnx / nl; nrm[p + 1] = wny / nl; nrm[p + 2] = wnz / nl;
        if (nb) {
          const sg = nrm[p] * ux + nrm[p + 1] * uy + nrm[p + 2] * uz < 0 ? -1 : 1;
          const bx = nrm[p] * sg * 0.38 + ux * 0.62, by = nrm[p + 1] * sg * 0.38 + uy * 0.62, bz = nrm[p + 2] * sg * 0.38 + uz * 0.62, bl = Math.hypot(bx, by, bz) || 1;
          nrm[p] = bx / bl; nrm[p + 1] = by / bl; nrm[p + 2] = bz / bl;
        }
        tan[vo * 4] = R[0] * tx + R[3] * ty + R[6] * tz; tan[vo * 4 + 1] = R[1] * tx + R[4] * ty + R[7] * tz; tan[vo * 4 + 2] = R[2] * tx + R[5] * ty + R[8] * tz; tan[vo * 4 + 3] = tws;
        uv[vo * 2] = u_; uv[vo * 2 + 1] = v_;
        for (let c = 0; c < 4; c++) { aB[vo * 4 + c] = B8[oB + c]; aC[vo * 4 + c] = B8[oC + c]; aD[vo * 4 + c] = B8[oD + c]; }
        vo++;
      };
      if (kind === 1) {   // twig: 4-sided tapered tube, 2 rings
        const h0 = B8[oA] / 255 * 0.006 * sw, h1 = B8[oA + 1] / 255 * 0.006 * sw;
        for (let ring = 0; ring < 2; ring++) for (let q = 0; q < 4; q++) {
          const a = q * Math.PI / 2, ca = Math.cos(a), sa = Math.sin(a), h = ring ? h1 : h0;
          put(ca * h, ring * L, sa * h, ca, 0, sa, tw.x + (q / 1.5 - 1) * tw.z, tw.y - ring * tw.w, 0, 1, 0, 1);
        }
        for (let q = 0; q < 4; q++) { const a = v0 + q, b = v0 + ((q + 1) & 3), c = a + 4, e = b + 4; index[io++] = a; index[io++] = e; index[io++] = b; index[io++] = a; index[io++] = c; index[io++] = e; }   // r6 h8: outward-facing winding
        stats.twigs++;
        continue;
      }
      const cellI = B8[oB + 1] >> 1, mir = (B8[oB + 1] & 1) ? -1 : 1;
      const cu = cells[cellI];
      const S = [B8[oS] / 255 * 1.5, B8[oS + 1] / 255 * 1.5, B8[oS + 2] / 255 * 1.5, B8[oS + 3] / 255 * 1.5];
      const hw = (v) => (v < 0.33333 ? S[0] + (S[1] - S[0]) * v * 3 : v < 0.66667 ? S[1] + (S[2] - S[1]) * (v * 3 - 1) : S[2] + (S[3] - S[2]) * (v * 3 - 2));
      const Ls = L * sw;
      stats.leaves++;
      if (d >= NEAR3) {   // flat leaf-shaped quad (the atlas alpha cuts the silhouette)
        const hm = Math.max(S[0], S[1], S[2], S[3]);
        for (let q = 0; q < 4; q++) {
          const u = q & 1 ? 1 : -1, v = q >> 1;
          put(u * hm * Ls, v * Ls, 0, 0, 0, 1, cu.x + u * hm * cu.z * mir, cu.y - v * cu.w, mir, 0, 0, -mir);
        }
        index[io++] = v0; index[io++] = v0 + 1; index[io++] = v0 + 3; index[io++] = v0; index[io++] = v0 + 3; index[io++] = v0 + 2;
        stats.quads++;
        continue;
      }
      const flat = smooth(B1 - m1, B1, d), kf = 1 - flat;
      const fold = B8[oA] / 255 * 1.2 * kf, curl = (B8[oA + 1] / 255 * 0.6 - 0.1) * kf, cup = B8[oA + 2] / 255 * kf, twv = (B8[oA + 3] / 255 * 2 - 1) * kf;
      const blade = (u, v, out) => {
        const h = hw(v), x = u * h;
        let z = fold * Math.abs(x) - curl * v * v + cup * h * (1 - u * u);
        z += twv * x * v; z -= cup * 0.6 * h * u * u * u * u;
        out[0] = x; out[1] = v; out[2] = z; return out;
      };
      const nc = d < NEAR5 ? 5 : 3;
      for (let r = 0; r < 4; r++) for (let c = 0; c < nc; c++) {
        const u = c / ((nc - 1) / 2) - 1, v = r / 3;
        blade(u, v, lp);
        blade(Math.min(u + 0.08, 1), v, la); blade(Math.max(u - 0.08, -1), v, lb);
        const ax_ = la[0] - lb[0], ay_ = la[1] - lb[1], az_ = la[2] - lb[2];
        blade(u, Math.min(v + 0.08, 1), la); blade(u, Math.max(v - 0.08, 0), lc);
        const bx_ = la[0] - lc[0], by_ = la[1] - lc[1], bz_ = la[2] - lc[2];
        const nx = ay_ * bz_ - az_ * by_, ny = az_ * bx_ - ax_ * bz_, nz = ax_ * by_ - ay_ * bx_;
        put(lp[0] * Ls, lp[1] * Ls, lp[2] * Ls, nx, ny, nz, cu.x + lp[0] * cu.z * mir, cu.y - v * cu.w, mir * ax_, mir * ay_, mir * az_, -mir);
      }
      for (let r = 0; r < 3; r++) for (let c = 0; c < nc - 1; c++) { const a = v0 + r * nc + c, b = a + 1, e = a + nc, f = e + 1; index[io++] = a; index[io++] = b; index[io++] = f; index[io++] = a; index[io++] = f; index[io++] = e; }
      stats.shaped++;
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos.subarray(0, vo * 3), 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nrm.subarray(0, vo * 3), 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv.subarray(0, vo * 2), 2));
  g.setAttribute('tangent', new THREE.BufferAttribute(tan.subarray(0, vo * 4), 4));
  g.setAttribute('tlB', new THREE.BufferAttribute(aB.subarray(0, vo * 4), 4, false));
  g.setAttribute('tlC', new THREE.BufferAttribute(aC.subarray(0, vo * 4), 4, true));
  g.setAttribute('tlD', new THREE.BufferAttribute(aD.subarray(0, vo * 4), 4, false));
  g.setAttribute('tlPM', new THREE.BufferAttribute(aPM.subarray(0, vo), 1, false));
  g.setIndex(new THREE.BufferAttribute(index.subarray(0, io), 1));
  g.computeBoundingSphere(); g.computeBoundingBox();
  g.name = 'leaves_true_pm';
  stats.verts = vo; stats.tris = io / 3;
  return { geometry: g, stats };
}
