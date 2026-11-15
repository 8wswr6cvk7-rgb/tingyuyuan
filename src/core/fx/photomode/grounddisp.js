// photomode/grounddisp.js — r7 s3 GROUND plan V2 (PT side, r7_s3_parity): REAL DISPLACED GROUND for the path tracer.
//
// One generator for the V1 target patch (photomode/gtarget.js, 5 mm, 2 x 2 m) and the V3 camera rings (later). Pure JS, no three.js,
// no DOM: unit-tested in node (shots/r7/s3/ground/v1/test_grounddisp.mjs). Nothing imports it on default pages.
//
// INPUT   a regular grid in a yawed frame (dispGrid) and the HEIGHT CAPTURE on it: one texel per vertex, 4 floats per vertex
//         (coarse terrain y, micro relief m, meso relief m, valid [+ puddle mask: alpha = 1 + pud]) = a bake pass of matint's OWN ground shader (bake.js; planner 11-10:
//         the same numbers as RT by construction, band-limited at the grid spacing by the texture mip). valid < .5 = not terrain there
//         (paving, court mosaic): no patch triangles, the original geometry stays. With a GROUND-ONLY capture (bake.captureHeights
//         { groundOnly }) every cell of the terrain is valid and opt.covered marks the cells where something baked lies ON the ground
//         (stepping slabs, paving): the patch then runs on under them (no hole beside a stone when the coarse terrain is clipped away).
// OUTPUT  world positions / normals / index of the displaced surface: y = coarse + w x (micro + meso + fillet), w = 0 on the patch
//         border (the surface meets the coarse terrain exactly) rising to 1 over `fade` m, and 0 -> 1 over `validFade` m away from
//         non-terrain cells; a skirt on the rectangle border hides sub-mm T-junction pinholes; surface(x, z) / normalAt(x, z) for
//         contact's microPatch instances and for re-seating ground-resting instances; clipOutside() cuts the coarse terrain triangles
//         against the patch rectangle (convert.js), so no coarse triangle is left under the patch.
// Conventions: grid vertex (i, j), i along U = (cos yaw, sin yaw), j along V = (-sin yaw, cos yaw) in world (x, z); capture array
// index = (j * nu + i) * 4; triangle winding (a, a + V, a + U) = +y up.

/** grid over a rectangle centred at (cx, cz), su x sv metres, turned by yaw (rad); spacing is adjusted so the rectangle is covered exactly */
export function dispGrid({ cx, cz, yaw = 0, su, sv, spacing }) {
  const nu = Math.max(2, Math.round(su / spacing) + 1), nv = Math.max(2, Math.round(sv / spacing) + 1);
  const du = su / (nu - 1), dv = sv / (nv - 1);
  const ux = Math.cos(yaw), uz = Math.sin(yaw), vx = -uz, vz = ux;
  return {
    cx, cz, yaw, su, sv, nu, nv, du, dv, ux, uz, vx, vz,
    /** world x / z of vertex (i, j) (fractional allowed) */
    x: (i, j) => cx + (i * du - su / 2) * ux + (j * dv - sv / 2) * vx,
    z: (i, j) => cz + (i * du - su / 2) * uz + (j * dv - sv / 2) * vz,
    /** world (x, z) -> fractional grid coordinates [fi, fj] */
    ij: (x, z) => { const dx = x - cx, dz = z - cz; return [(dx * ux + dz * uz + su / 2) / du, (dx * vx + dz * vz + sv / 2) / dv]; },
  };
}

const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

const PUD_SOFT = 0.0015;   // m: rounding of the puddle shore (smooth maximum of the ground and the water level)
const PUD_REACH = 6;       // cells: how far the water may spread beyond the puddle mask into hollows below its level

/** for every cell: chamfer distance (m) to the nearest OPEN cell (mask 0) and that cell's index (-1 when there is none) */
function nearestOpen(mask, nu, nv, du, dv) {
  const n = nu * nv, D = new Float32Array(n).fill(1e9), S = new Int32Array(n).fill(-1), dd = Math.hypot(du, dv);
  for (let k = 0; k < n; k++) if (!mask[k]) { D[k] = 0; S[k] = k; }
  const take = (k, q, step) => { const d = D[q] + step; if (d < D[k]) { D[k] = d; S[k] = S[q]; } };
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
    const k = j * nu + i;
    if (i > 0) take(k, k - 1, du);
    if (j > 0) { take(k, k - nu, dv); if (i > 0) take(k, k - nu - 1, dd); if (i < nu - 1) take(k, k - nu + 1, dd); }
  }
  for (let j = nv - 1; j >= 0; j--) for (let i = nu - 1; i >= 0; i--) {
    const k = j * nu + i;
    if (i < nu - 1) take(k, k + 1, du);
    if (j < nv - 1) { take(k, k + nu, dv); if (i < nu - 1) take(k, k + nu + 1, dd); if (i > 0) take(k, k + nu - 1, dd); }
  }
  return { D, S };
}

/** chamfer distance (m) to the nearest invalid cell; Infinity-like (1e9) when there is none */
function distToInvalid(valid, nu, nv, du, dv) {
  const D = new Float32Array(nu * nv).fill(1e9), dd = Math.hypot(du, dv);
  let any = false;
  for (let k = 0; k < D.length; k++) if (!valid[k]) { D[k] = 0; any = true; }
  if (!any) return D;
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
    const k = j * nu + i; let d = D[k];
    if (i > 0) d = Math.min(d, D[k - 1] + du);
    if (j > 0) { d = Math.min(d, D[k - nu] + dv); if (i > 0) d = Math.min(d, D[k - nu - 1] + dd); if (i < nu - 1) d = Math.min(d, D[k - nu + 1] + dd); }
    D[k] = d;
  }
  for (let j = nv - 1; j >= 0; j--) for (let i = nu - 1; i >= 0; i--) {
    const k = j * nu + i; let d = D[k];
    if (i < nu - 1) d = Math.min(d, D[k + 1] + du);
    if (j < nv - 1) { d = Math.min(d, D[k + nu] + dv); if (i < nu - 1) d = Math.min(d, D[k + nu + 1] + dd); if (i > 0) d = Math.min(d, D[k + nu - 1] + dd); }
    D[k] = d;
  }
  return D;
}

/**
 * The displaced surface. `H` = Float32Array(nu * nv * 4): coarse y, micro (m), meso (m), valid. Options:
 *   fillet(x, z) -> m   contact's soil fillet (fillet.js filletHeight bound to CONTACT), added to the displacement
 *   fade         m      border ramp of the displacement (default 0.2)
 *   validFade    m      ramp away from non-terrain cells (default 0.1)
 *   covered      Uint8Array(nu * nv), 1 = a baked stone / paving lies on the ground there (the ground-only capture is valid under it),
 *                       2 = a natural footprint (rock base, trunk, root): the rim height is held under it, no sink
 *   coverFade    m      ramp of the MESO term away from covered cells (default 0.05: a slab keeps its seat; micro + fillet are not ramped)
 *   coverSink    m      the ground under a covered cell lies at least this far BELOW the coarse terrain (default 0.012): soil cannot
 *                       poke through a stone that sits a few mm proud; dispAt / baseAt are 0 there (what lies ON the stone stays)
 *   coverIn0 / coverIn1  m  the sink starts coverIn0 (0.015) INSIDE the footprint and is full at coverIn1 (0.045): up to there the soil
 *                       keeps the slow height (fillet + meso) of its nearest open cell, so there is no step at the outline
 *   pudFlat      0..1   standing water is flat: hollows inside a puddle (pud >= 0.5) are filled to the pudQ quantile (0.8) of the
 *                       displacement inside that puddle (default 1; 0 = off); S.pud = the under-water mask then
 *   plane        Float32Array(nu * nv): world y of a traced PUDDLE PLANE above each cell (NaN = none; planes-on builds, gtarget.js
 *                       planeGrid). Inside the plane's outline the ground is cut down to at least planeDepth (0.003) below the plane,
 *                       ramped in over planeIn (0.02) from the outline (at the outline the relief is free: the shore = where the ground
 *                       meets the level); hollows keep their relief (the puddle floor); no fillet mound there
 *   microK / mesoK / filletK   strengths (ablations: 0 = that term off)
 *   amp          0..1   amplitude of the WHOLE displacement (default 1; gtarget.js nearK: the patch fades to the coarse ground as the
 *                       nearest visible ground moves out of the group's range); 0 = the coarse terrain exactly
 *   skirt        m      depth of the border skirt (default 0.02; 0 = none)
 */
export function buildDisplaced(grid, H, opt = {}) {
  const { nu, nv, du, dv, ux, uz, vx, vz } = grid;
  const fade = opt.fade ?? 0.2, validFade = opt.validFade ?? 0.1, skirt = opt.skirt ?? 0.02;
  const kMi = opt.microK ?? 1, kMe = opt.mesoK ?? 1, kFi = opt.filletK ?? 1, fillet = opt.fillet || null;
  const amp = Math.min(1, Math.max(0, opt.amp ?? 1));
  if (H.length < nu * nv * 4) throw new Error(`grounddisp: capture has ${H.length} floats, grid needs ${nu * nv * 4}`);
  const n = nu * nv;
  const valid = new Uint8Array(n);
  for (let k = 0; k < n; k++) valid[k] = H[k * 4 + 3] >= 0.5 && Number.isFinite(H[k * 4]) ? 1 : 0;
  const DI = distToInvalid(valid, nu, nv, du, dv);
  const cov = opt.covered && opt.covered.length >= n ? opt.covered : null, coverFade = opt.coverFade ?? 0.05, coverSink = opt.coverSink ?? 0.012;
  const coverIn0 = opt.coverIn0 ?? 0.015, coverIn1 = Math.max(opt.coverIn1 ?? 0.045, coverIn0 + 1e-4), pudFlat = Math.min(1, Math.max(0, opt.pudFlat ?? 1)), pudQ = opt.pudQ ?? 0.8;
  const pl = opt.plane && opt.plane.length >= n ? opt.plane : null, planeDepth = opt.planeDepth ?? 0.003, planeIn = Math.max(opt.planeIn ?? 0.02, 1e-4);
  const pudK = pl ? 1 : pudFlat;   // the fillet mound is taken out inside a puddle when the water is level: my own fill, or a traced plane
  let DC = null, nCov = 0, NO = null;
  if (cov) { const open = new Uint8Array(n); for (let k = 0; k < n; k++) { open[k] = cov[k] ? 0 : 1; if (cov[k]) nCov++; } DC = distToInvalid(open, nu, nv, du, dv); NO = nearestOpen(cov, nu, nv, du, dv); }
  const y = new Float32Array(n), d = new Float32Array(n), dLow = new Float32Array(n), pud = new Float32Array(n);   // pud = the capture alpha - 1 (matint static puddle mask 0..1)
  const dSeat = cov ? new Float32Array(n) : d;   // displacement for re-seating: 0 over covered cells (what rests on a stone stays on it)
  const mic = new Float32Array(n), fw = new Float32Array(n);   // the micro term per cell; the puddle fill weight (1 = flat water)
  let dMin = Infinity, dMax = -Infinity, masked = 0, sunk = 0;
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
    const k = j * nu + i;
    if (!valid[k]) { y[k] = NaN; masked++; continue; }
    const border = Math.min(i * du, (nu - 1 - i) * du, j * dv, (nv - 1 - j) * dv);
    const w = smooth(0, fade, border) * (DI[k] >= 1e8 ? 1 : smooth(0, validFade, DI[k]));
    let hl = kMe * H[k * 4 + 2] * (DC && DC[k] < 1e8 && coverFade > 0 ? smooth(0, coverFade, DC[k]) : 1);   // the slow part (meso + fillet): what draped meshes (moss cushion lobes) follow, so they keep their shape
    pud[k] = Math.min(1, Math.max(0, H[k * 4 + 3] - 1));
    if (fillet && kFi > 0) hl += kFi * (fillet(grid.x(i, j), grid.z(i, j)) || 0) * (pudK > 0 ? 1 - pudK * smooth(0.4, 0.7, pud[k]) : 1);   // no mound inside a puddle
    const h = kMi * H[k * 4 + 1] + hl;
    dLow[k] = w * hl;
    d[k] = w * h;
    mic[k] = w * kMi * H[k * 4 + 1];
  }
  // standing water: fill the hollows of every puddle up to its level (open cells; fw = how far a cell was flattened)
  let pudComps = 0, pudCells = 0, pudFilled = 0, pudFlood = 0;
  if (pudFlat > 0) {
    const lab = new Uint8Array(n), dep = new Uint8Array(n), stack = new Int32Array(n), cells = [];
    const inP = (q) => valid[q] && !(cov && cov[q]) && pud[q] >= 0.5;
    for (let k0 = 0; k0 < n; k0++) {
      if (lab[k0] || !inP(k0)) continue;
      let sp = 0; stack[sp++] = k0; lab[k0] = 1; cells.length = 0;
      while (sp > 0) {
        const k = stack[--sp]; cells.push(k);
        const i = k % nu, j = (k - i) / nu;
        if (i > 0 && !lab[k - 1] && inP(k - 1)) { lab[k - 1] = 1; stack[sp++] = k - 1; }
        if (i < nu - 1 && !lab[k + 1] && inP(k + 1)) { lab[k + 1] = 1; stack[sp++] = k + 1; }
        if (j > 0 && !lab[k - nu] && inP(k - nu)) { lab[k - nu] = 1; stack[sp++] = k - nu; }
        if (j < nv - 1 && !lab[k + nu] && inP(k + nu)) { lab[k + nu] = 1; stack[sp++] = k + nu; }
      }
      const ds = Float32Array.from(cells, (k) => d[k]).sort();
      const c = ds[Math.min(ds.length - 1, Math.floor(pudQ * (ds.length - 1)))];
      pudComps++; pudCells += cells.length;
      // FLOOD: the water spreads into every connected hollow below its level (the shore = a height contour, not the mask raster)
      const nIn = cells.length; let qh = 0;
      for (const k of cells) dep[k] = 1;
      while (qh < cells.length) {
        const k = cells[qh++], dk = dep[k]; if (dk > PUD_REACH) continue;
        const i = k % nu, j = (k - i) / nu;
        for (const q of [i > 0 ? k - 1 : -1, i < nu - 1 ? k + 1 : -1, j > 0 ? k - nu : -1, j < nv - 1 ? k + nu : -1]) {
          if (q < 0 || lab[q] || !valid[q] || (cov && cov[q]) || !(d[q] < c + 3 * PUD_SOFT)) continue;   // + the reach of the smooth maximum: no step where the ground is near the level
          lab[q] = 2; dep[q] = dk + 1; cells.push(q); pudFlood++;
        }
      }
      for (let m = 0; m < cells.length; m++) {
        const k = cells[m], d0 = d[k];
        const wgt = pudFlat * (m < nIn ? 1 : 1 - smooth(0.6 * PUD_REACH, PUD_REACH, dep[k] - 1));
        const e = (d0 - c) / PUD_SOFT, up = c + PUD_SOFT * (e > 30 ? e : Math.log1p(Math.exp(e)));   // smooth max(d0, c): no crease along cell edges at the shore
        d[k] = d0 + (up - d0) * wgt;
        if (d0 < c) { fw[k] = wgt; if (wgt > 0.5) pudFilled++; }
        pud[k] = wgt * (1 - smooth(0.0003, 0.0015, d[k] - c));   // the UNDER-WATER mask: the final surface within ~1 mm of the level (islands / the shore are not water)
      }
    }
    for (let k = 0; k < n; k++) if (!lab[k]) pud[k] = 0;   // outside the components nothing is level (covered cells: set below)
  }
  // a traced puddle plane above the patch: the ground inside its outline goes under the water (smooth minimum with plane - planeDepth,
  // ramped in from the outline); hollows below that keep their relief. The cap is never below the coarse terrain by more than the
  // plane's own rule allows (puddles.js: plane = highest coarse texel + lift), so the patch border still meets the coarse ground
  let plCells = 0, plCut = 0;
  if (pl) {
    const has = new Uint8Array(n);
    for (let k = 0; k < n; k++) has[k] = valid[k] && Number.isFinite(pl[k]) ? 1 : 0;
    const DP = distToInvalid(has, nu, nv, du, dv);   // distance to the nearest cell WITHOUT a plane = to the plane's outline
    for (let k = 0; k < n; k++) {
      if (!has[k] || (cov && cov[k])) continue;
      plCells++;
      const w = DP[k] >= 1e8 ? 1 : smooth(0, planeIn, DP[k]), d0 = d[k], cap = pl[k] - planeDepth - H[k * 4];
      const e = (cap - d0) / PUD_SOFT, low = cap - PUD_SOFT * (e > 30 ? e : Math.log1p(Math.exp(e)));   // smooth min(d0, cap)
      d[k] = d0 + (low - d0) * w;
      if (d0 > cap) { plCut++; if (w > fw[k]) fw[k] = w; }   // cut cells are level: a stone rim beside them continues the level (as for filled water)
      const eL = (cap - dLow[k]) / PUD_SOFT, lowL = cap - PUD_SOFT * (eL > 30 ? eL : Math.log1p(Math.exp(eL)));
      dLow[k] += (lowL - dLow[k]) * w;   // the slow part (what draped meshes follow) goes under the water by the same rule
    }
  }
  // under a stone: the rim continues the slow surface of the nearest open cell (flat water stays flat), then the soil dips below
  // the coarse terrain; the stone's own side hides the join
  if (cov) for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
    const k = j * nu + i;
    if (!valid[k]) continue;
    if (!cov[k]) { dSeat[k] = d[k]; continue; }
    const border = Math.min(i * du, (nu - 1 - i) * du, j * dv, (nv - 1 - j) * dv);
    const src = NO.S[k], okS = src >= 0 && valid[src] && !cov[src], f = okS ? fw[src] : 0;
    const top = (okS ? d[src] - mic[src] * (1 - f) : 0) + mic[k] * (1 - f);
    const t = coverSink > 0 && cov[k] === 1 ? smooth(coverIn0, coverIn1, NO.D[k]) : 0;   // cover 2 (natural footprint): hold only, no sink
    const lim = Math.min(top, -coverSink * smooth(0, fade, border));
    d[k] = top + (lim - top) * t;
    if (t > 0) sunk++;
    dLow[k] = 0; dSeat[k] = 0;
    if (pudFlat > 0) pud[k] = okS ? pud[src] * (1 - t) : 0;   // the water look continues under the rim (no 1 cm raster edge in the shading)
  }
  for (let k = 0; k < n; k++) {
    if (!valid[k]) continue;
    if (amp < 1) { d[k] *= amp; dLow[k] *= amp; if (cov) dSeat[k] *= amp; if (pudFlat > 0) pud[k] *= amp; }   // the whole patch fades to the coarse ground
    y[k] = H[k * 4] + d[k];
    if (d[k] < dMin) dMin = d[k]; if (d[k] > dMax) dMax = d[k];
  }
  // normals: central differences of the final surface (one-sided at the border / beside invalid cells), world space
  const nrm = new Float32Array(n * 3);
  const yv = (i, j) => (i >= 0 && i < nu && j >= 0 && j < nv && valid[j * nu + i] ? y[j * nu + i] : NaN);
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
    const k = j * nu + i;
    if (!valid[k]) { nrm[k * 3 + 1] = 1; continue; }
    const c = y[k], a0 = yv(i - 1, j), a1 = yv(i + 1, j), b0 = yv(i, j - 1), b1 = yv(i, j + 1);
    const gu = !Number.isNaN(a0) && !Number.isNaN(a1) ? (a1 - a0) / (2 * du) : !Number.isNaN(a1) ? (a1 - c) / du : !Number.isNaN(a0) ? (c - a0) / du : 0;
    const gv = !Number.isNaN(b0) && !Number.isNaN(b1) ? (b1 - b0) / (2 * dv) : !Number.isNaN(b1) ? (b1 - c) / dv : !Number.isNaN(b0) ? (c - b0) / dv : 0;
    const nx = -(gu * ux + gv * vx), nz = -(gu * uz + gv * vz), l = Math.hypot(nx, 1, nz);
    nrm[k * 3] = nx / l; nrm[k * 3 + 1] = 1 / l; nrm[k * 3 + 2] = nz / l;
  }
  // vertices: compact the valid ones; triangles: quads whose 4 corners are valid, alternating diagonal
  const vid = new Int32Array(n).fill(-1);
  let vc = 0;
  for (let k = 0; k < n; k++) if (valid[k]) vid[k] = vc++;
  const sk = skirt > 0 ? 2 * (nu + nv) : 0;
  const pos = new Float32Array((vc + sk) * 3), nor = new Float32Array((vc + sk) * 3), cY = new Float32Array(vc + sk);   // cY = the COARSE terrain y of each output vertex (tile assignment)
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
    const k = j * nu + i, o = vid[k];
    if (o < 0) continue;
    pos[o * 3] = grid.x(i, j); pos[o * 3 + 1] = y[k]; pos[o * 3 + 2] = grid.z(i, j); cY[o] = H[k * 4];
    nor[o * 3] = nrm[k * 3]; nor[o * 3 + 1] = nrm[k * 3 + 1]; nor[o * 3 + 2] = nrm[k * 3 + 2];
  }
  const idx = [];
  for (let j = 0; j < nv - 1; j++) for (let i = 0; i < nu - 1; i++) {
    const a = vid[j * nu + i], b = vid[j * nu + i + 1], c = vid[(j + 1) * nu + i], e = vid[(j + 1) * nu + i + 1];
    if (a < 0 || b < 0 || c < 0 || e < 0) continue;
    if ((i + j) & 1) idx.push(a, c, b, b, c, e); else idx.push(a, c, e, a, e, b);
  }
  const top = idx.length / 3;
  // skirt along the rectangle border: border vertices doubled `skirt` m lower (hides T-junction pinholes against the clipped coarse terrain)
  let so = vc;
  if (skirt > 0) {
    const ring = [];
    for (let i = 0; i < nu; i++) ring.push(i);                                  // j = 0, i up
    for (let j = 1; j < nv; j++) ring.push(j * nu + nu - 1);                    // i = nu - 1, j up
    for (let i = nu - 2; i >= 0; i--) ring.push((nv - 1) * nu + i);             // j = nv - 1, i down
    for (let j = nv - 2; j >= 1; j--) ring.push(j * nu);                        // i = 0, j down
    const low = new Int32Array(ring.length).fill(-1);
    for (let r = 0; r < ring.length; r++) {
      const o = vid[ring[r]];
      if (o < 0) continue;
      pos[so * 3] = pos[o * 3]; pos[so * 3 + 1] = pos[o * 3 + 1] - skirt; pos[so * 3 + 2] = pos[o * 3 + 2];
      nor[so * 3] = nor[o * 3]; nor[so * 3 + 1] = nor[o * 3 + 1]; nor[so * 3 + 2] = nor[o * 3 + 2];
      cY[so] = cY[o];
      low[r] = so++;
    }
    for (let r = 0; r < ring.length; r++) {
      const r1 = (r + 1) % ring.length, a = vid[ring[r]], b = vid[ring[r1]];
      if (a < 0 || b < 0 || low[r] < 0 || low[r1] < 0) continue;
      idx.push(a, b, low[r], b, low[r1], low[r]);
    }
  }
  const positions = pos.subarray(0, so * 3), normals = nor.subarray(0, so * 3);
  const bil = (A, fi, fj, stride, off) => {
    const i0 = Math.min(nu - 2, Math.max(0, Math.floor(fi))), j0 = Math.min(nv - 2, Math.max(0, Math.floor(fj)));
    const tx = Math.min(1, Math.max(0, fi - i0)), tz = Math.min(1, Math.max(0, fj - j0)), k = j0 * nu + i0;
    if (!(valid[k] && valid[k + 1] && valid[k + nu] && valid[k + nu + 1])) return NaN;
    const a = A[k * stride + off], b = A[(k + 1) * stride + off], c = A[(k + nu) * stride + off], e = A[(k + nu + 1) * stride + off];
    return (a * (1 - tx) + b * tx) * (1 - tz) + (c * (1 - tx) + e * tx) * tz;
  };
  const inRect = (fi, fj, m = -1e-9) => fi >= m && fj >= m && fi <= nu - 1 - m && fj <= nv - 1 - m;   // tolerant of roundoff exactly on the border
  return {
    grid, y, d, dLow, pud, valid, positions, normals, coarseY: cY.subarray(0, so), index: new Uint32Array(idx),
    stats: { nu, nv, amp, verts: so, tris: idx.length / 3, top, skirtTris: idx.length / 3 - top, masked, covered: nCov, sunk, pud: { comps: pudComps, cells: pudCells, filled: pudFilled, flooded: pudFlood }, plane: pl ? { cells: plCells, cut: plCut } : null, dMin: masked === n ? 0 : dMin, dMax: masked === n ? 0 : dMax },
    /** matint's static puddle mask 0..1 at world (x, z) (0 outside / on non-terrain cells) */
    pudAt(x, z) { const [fi, fj] = grid.ij(x, z); if (!inRect(fi, fj)) return 0; const v = bil(pud, fi, fj, 1, 0); return Number.isNaN(v) ? 0 : v; },
    /** y of the displaced surface at world (x, z); null outside the patch or on non-terrain cells */
    surface(x, z) { const [fi, fj] = grid.ij(x, z); if (!inRect(fi, fj)) return null; const v = bil(y, fi, fj, 1, 0); return Number.isNaN(v) ? null : v; },
    /** like surface() but ALWAYS a number: clamped to the patch border outside the rectangle, NaN on non-terrain cells (the callback for
     *  contact microPatch opts.surface, which takes finite differences a few mm past the edge) */
    height(x, z) { const [fi, fj] = grid.ij(x, z); return bil(y, Math.min(nu - 1, Math.max(0, fi)), Math.min(nv - 1, Math.max(0, fj)), 1, 0); },
    /** displacement (m) at world (x, z): 0 outside (for re-seating ground-resting instances) */
    dispAt(x, z) { const [fi, fj] = grid.ij(x, z); if (!inRect(fi, fj)) return 0; const v = bil(dSeat, fi, fj, 1, 0); return Number.isNaN(v) ? 0 : v; },
    /** the slow displacement only (meso + fillet, no micro) at world (x, z): 0 outside. For per-vertex re-seating of DRAPED meshes
     *  (userData.pmGroundDrape: merged moss cushion lobes), which must not pick up the mm-scale micro relief */
    baseAt(x, z) { const [fi, fj] = grid.ij(x, z); if (!inRect(fi, fj)) return 0; const v = bil(dLow, fi, fj, 1, 0); return Number.isNaN(v) ? 0 : v; },
    /** unit normal of the displaced surface at world (x, z) -> out[3]; false outside */
    normalAt(x, z, out) {
      const [fi, fj] = grid.ij(x, z);
      if (!inRect(fi, fj)) return false;
      const a = bil(nrm, fi, fj, 3, 0), b = bil(nrm, fi, fj, 3, 1), c = bil(nrm, fi, fj, 3, 2);
      if (Number.isNaN(a)) return false;
      const l = Math.hypot(a, b, c) || 1; out[0] = a / l; out[1] = b / l; out[2] = c / l; return true;
    },
    /** true when world (x, z) lies inside the patch rectangle (the region clipOutside removes from the coarse terrain) */
    inside(x, z) { const [fi, fj] = grid.ij(x, z); return inRect(fi, fj); },
  };
}

// ---- coarse terrain clipping (convert.js): the part of a triangle OUTSIDE the patch rectangle ----
// Points are barycentric triples over the input triangle, so the caller interpolates any attribute. Sequential half-plane split of a
// convex polygon: the piece outside edge e is emitted (convex), the rest goes on; what remains after 4 edges is inside = dropped.
function splitPoly(poly, f) {   // f(point) > 0 = keep side; returns [kept, cut] (convex polygons, possibly empty)
  const keep = [], cut = [];
  for (let k = 0; k < poly.length; k++) {
    const p = poly[k], q = poly[(k + 1) % poly.length], fp = f(p), fq = f(q);
    if (fp >= 0) keep.push(p); if (fp <= 0) cut.push(p);
    if ((fp > 0 && fq < 0) || (fp < 0 && fq > 0)) { const t = fp / (fp - fq), m = [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t, p[2] + (q[2] - p[2]) * t]; keep.push(m); cut.push(m); }
  }
  return [keep.length >= 3 ? keep : [], cut.length >= 3 ? cut : []];
}

/**
 * Clip triangle (ax, az) (bx, bz) (cx, cz) against the patch rectangle of `grid`. Returns null when the triangle is untouched (wholly
 * outside), [] when it is wholly inside (drop it), else a list of triangles, each 3 barycentric triples [wa, wb, wc].
 */
export function clipOutside(grid, ax, az, bx, bz, cx, cz) {
  const A = grid.ij(ax, az), B = grid.ij(bx, bz), C = grid.ij(cx, cz), mi = grid.nu - 1, mj = grid.nv - 1;
  const out = (p) => (p[0] < 0 ? 1 : p[0] > mi ? 2 : 0) | (p[1] < 0 ? 4 : p[1] > mj ? 8 : 0);
  const oa = out(A), ob = out(B), oc = out(C);
  if (oa & ob & oc) return null;                 // all beyond one edge: untouched
  if (!(oa | ob | oc)) return [];                // all inside the (convex) rectangle
  const fi = (w) => w[0] * A[0] + w[1] * B[0] + w[2] * C[0], fj = (w) => w[0] * A[1] + w[1] * B[1] + w[2] * C[1];
  const edges = [(w) => fi(w), (w) => mi - fi(w), (w) => fj(w), (w) => mj - fj(w)];   // > 0 = inside that edge
  let poly = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  const tris = [];
  for (const f of edges) {
    if (!poly.length) break;
    const [keep, cut] = splitPoly(poly, f);
    for (let k = 1; k + 1 < cut.length; k++) tris.push([cut[0], cut[k], cut[k + 1]]);
    poly = keep;
  }
  if (!poly.length) return null;   // nothing of the triangle is inside the rectangle: untouched
  // drop degenerate slivers (area relative to the triangle, in barycentric space)
  const area = (t) => Math.abs((t[1][0] - t[0][0]) * (t[2][1] - t[0][1]) - (t[2][0] - t[0][0]) * (t[1][1] - t[0][1]));
  return tris.filter((t) => area(t) > 1e-9);
}
