// Low-level geometry builder for hall_joinery.
// Everything is emitted as flat-shaded, non-indexed triangles into "buckets" (one bucket = one
// material = one draw call). A transform stack lets leaves/panels be authored in their own local
// frame (x = across, y = up, z = depth / outward normal) and then placed (incl. open rotations).
// UVs are in metres (world scale); for wood, U runs along the grain.
import * as THREE from 'three';

export class Bucket {
  constructor(name, opts = {}) {
    this.name = name;
    this.p = []; this.n = []; this.uv = []; this.c = [];
    this.uv1 = opts.uv1 ? [] : null;
    this.glow = opts.glow ? [] : null;
    // r3: floors carry a polish factor in the same slot under another name: fx gi treats every mesh with a
    // 'glow' attribute as a translucent sheet (paper), which double-patched the floor_tile shader.
    this.glowName = opts.glowName || 'glow';
    // r3: per-piece variation id for the materials library (attribute 'mlSlab', userData.slabVar on the material)
    this.slab = opts.slab ? [] : null;
  }
  get tris() { return this.p.length / 9; }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    if (this.uv1) g.setAttribute('uv1', new THREE.Float32BufferAttribute(this.uv1, 2));
    if (this.glow) g.setAttribute(this.glowName, new THREE.Float32BufferAttribute(this.glow, 2));
    if (this.slab) g.setAttribute('mlSlab', new THREE.Float32BufferAttribute(this.slab, 1));
    g.computeBoundingBox(); g.computeBoundingSphere();
    return g;
  }
}

const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3(), _d = new THREE.Vector3();
const _n = new THREE.Vector3(), _e1 = new THREE.Vector3(), _e2 = new THREE.Vector3(), _g = new THREE.Vector3();

export class Builder {
  constructor() {
    this.M = new THREE.Matrix4(); this.N = new THREE.Matrix3();
    this._stack = [];
    this.shade = null;          // optional (worldPos:Vector3, normal:Vector3, col:[r,g,b]) -> [r,g,b]
    this.uv1Rect = null;        // optional fn(localPoint) -> [u,v] for uv1
    this.glowFn = null;         // optional fn(worldPos) -> float
    this.slabV = 0.5;           // current piece id 0..1 (buckets with opts.slab)
    this.all = [];              // r3b: every real bucket (set by the caller) - needed by beginWarp / deform
    this._warps = [];
  }
  push(m) { this._stack.push(this.M.clone()); this.M.multiply(m); this.N.getNormalMatrix(this.M); return this; }
  pushT(x, y, z) { return this.push(new THREE.Matrix4().makeTranslation(x, y, z)); }
  pop() {
    // r3b: a warp registered at this depth (beginWarp inside a push) deforms everything emitted since, incl. the
    // pivots / pulls the caller adds after the leaf, right before the leaf's frame is popped
    const w = this._warps[this._warps.length - 1];
    if (w && w.depth === this._stack.length) { this._warps.pop(); this.deform(w.mark, w.M, w.fn); }
    this.M.copy(this._stack.pop()); this.N.getNormalMatrix(this.M); return this;
  }
  /** r3b: positions emitted so far per bucket (for deform). */
  mark() { const m = new Map(); for (const b of this.all) m.set(b, b.p.length); return m; }
  /**
   * r3b: deform every vertex emitted since `mark` in the local frame M (fn(v: Vector3 local) mutates v). Small
   * warps only (mm): normals are kept. Continuous fields keep all parts of a leaf joined.
   */
  deform(mark, M, fn) {
    const Mi = M.clone().invert(), v = new THREE.Vector3();
    for (const b of this.all) {
      const P = b.p;
      for (let i = mark.get(b) ?? 0; i < P.length; i += 3) {
        v.set(P[i], P[i + 1], P[i + 2]).applyMatrix4(Mi); fn(v); v.applyMatrix4(M);
        P[i] = v.x; P[i + 1] = v.y; P[i + 2] = v.z;
      }
    }
  }
  /** r3b: warp everything emitted from now until the pop() of the current frame with fn (in the current local frame). */
  beginWarp(fn) { if (fn && this.all.length) this._warps.push({ depth: this._stack.length, mark: this.mark(), M: this.M.clone(), fn }); }
  reset() { this.M.identity(); this.N.identity(); this._stack.length = 0; }

  /** Emit a convex polygon (3 or 4 pts, local coords) with flat normal n (local). Winding auto-fixed. */
  face(b, pts, n, uvs, col, uv1s, glows) {
    const M = this.M;
    _n.set(n[0], n[1], n[2]).applyMatrix3(this.N).normalize();
    if (b.pick) b = b.pick(_n);
    const P = pts.map((p) => new THREE.Vector3(p[0], p[1], p[2]).applyMatrix4(M));
    _e1.subVectors(P[1], P[0]); _e2.subVectors(P[2], P[0]);
    _g.crossVectors(_e1, _e2);
    let order = P.length === 4 ? [0, 1, 2, 0, 2, 3] : [0, 1, 2];
    if (_g.dot(_n) < 0) order = P.length === 4 ? [0, 2, 1, 0, 3, 2] : [0, 2, 1];
    const cols = Array.isArray(col[0]) ? col : null;
    for (const i of order) {
      const p = P[i];
      b.p.push(p.x, p.y, p.z);
      b.n.push(_n.x, _n.y, _n.z);
      b.uv.push(uvs[i][0], uvs[i][1]);
      let c = cols ? cols[i] : col;
      if (this.shade) c = this.shade(p, _n, c);
      b.c.push(c[0], c[1], c[2]);
      if (b.uv1) { const u1 = uv1s ? uv1s[i] : (this.uv1Rect ? this.uv1Rect(pts[i]) : [0, 0]); b.uv1.push(u1[0], u1[1]); }
      if (b.glow) { const gv = glows ? glows[i] : [1, 1]; b.glow.push(gv[0], gv[1]); }
      if (b.slab) b.slab.push(this.slabV);
    }
  }

  /**
   * Prism along A->B with a 2D profile in the (S,T) plane. profile: [[s,t],...] around origin.
   * opts: uOff, vOff, col, edgeK (multiplier for faces flagged as chamfers), capA, capB, chamferMask
   */
  prism(b, A, B, S, T, profile, o = {}) {
    const ax = B[0] - A[0], ay = B[1] - A[1], az = B[2] - A[2];
    const L = Math.hypot(ax, ay, az);
    const col = o.col || [1, 1, 1];
    const edgeK = o.edgeK ?? 1.1;
    const uO = o.uOff || 0, vO = o.vOff || 0;
    const n = profile.length;
    let per = 0;
    const P3 = (base, s, t) => [base[0] + S[0] * s + T[0] * t, base[1] + S[1] * s + T[1] * t, base[2] + S[2] * s + T[2] * t];
    for (let i = 0; i < (o.open ? n - 1 : n); i++) {
      const p0 = profile[i], p1 = profile[(i + 1) % n];
      const es = p1[0] - p0[0], et = p1[1] - p0[1];
      const el = Math.hypot(es, et);
      if (el < 1e-7) continue;
      let ns = et / el, nt = -es / el;
      const ms = (p0[0] + p1[0]) / 2, mt = (p0[1] + p1[1]) / 2;
      if (ns * ms + nt * mt < 0) { ns = -ns; nt = -nt; }
      const N3 = [S[0] * ns + T[0] * nt, S[1] * ns + T[1] * nt, S[2] * ns + T[2] * nt];
      const isCh = o.chamferMask ? o.chamferMask[i] : (Math.abs(ns) > 0.2 && Math.abs(nt) > 0.2);
      const c = isCh ? [col[0] * edgeK, col[1] * edgeK, col[2] * edgeK] : col;
      const v0 = vO + per, v1 = vO + per + el;
      this.face(b, [P3(A, p0[0], p0[1]), P3(A, p1[0], p1[1]), P3(B, p1[0], p1[1]), P3(B, p0[0], p0[1])], N3,
        [[uO, v0], [uO, v1], [uO + L, v1], [uO + L, v0]], c);
      per += el;
    }
    const capN = [ax / L, ay / L, az / L];
    const cap = (base, sign) => {
      for (let i = 1; i < n - 1; i++) {
        const q = [profile[0], profile[i], profile[i + 1]];
        this.face(b, q.map((p) => P3(base, p[0], p[1])), [capN[0] * sign, capN[1] * sign, capN[2] * sign],
          q.map((p) => [p[0] + uO, p[1] + vO]), col);
      }
    };
    if (o.capA) cap(A, -1);
    if (o.capB) cap(B, 1);
  }

  /**
   * Bar in the local XY plane from (x0,y0) to (x1,y1); width w (in-plane), depth z0..z1.
   * ext: extend both ends; c: chamfer.
   */
  bar(b, x0, y0, x1, y1, w, z0, z1, o = {}) {
    let dx = x1 - x0, dy = y1 - y0;
    const L = Math.hypot(dx, dy); if (L < 1e-5) return;
    dx /= L; dy /= L;
    const ext = o.ext ?? 0;
    const zc = (z0 + z1) / 2, hd = (z1 - z0) / 2, hw = w / 2;
    const A = [x0 - dx * ext, y0 - dy * ext, zc], B = [x1 + dx * ext, y1 + dy * ext, zc];
    const c = Math.min(o.c ?? 0.003, hw * 0.45, hd * 0.45);
    if (o.round) { // 浑面: the show faces are gently convex (strips catch a soft highlight along their length)
      const bulge = Math.min(0.0022, hw * 0.28), N = 4;
      const face = (sgn) => { const pts = []; for (let i = 0; i <= N; i++) { const s = (hw - c) * (1 - 2 * i / N) * sgn; pts.push([s, sgn * (hd + bulge * (1 - (s / (hw - c)) ** 2))]); } return pts; };
      let prof;
      if (o.backless) prof = [[hw, -hd], [hw, hd - c], ...face(1), [-hw, hd - c], [-hw, -hd]];
      else prof = [[hw, -hd + c], [hw, hd - c], ...face(1), [-hw, hd - c], [-hw, -hd + c], ...face(-1)];
      const mask = prof.map(() => false);
      this.prism(b, A, B, [-dy, dx, 0], [0, 0, 1], prof, { ...o, open: !!o.backless, chamferMask: mask });
      return;
    }
    if (o.backless) { // back face hidden (against paper): 5 faces, no back chamfers
      const prof = [[hw, -hd], [hw, hd - c], [hw - c, hd], [-hw + c, hd], [-hw, hd - c], [-hw, -hd]];
      this.prism(b, A, B, [-dy, dx, 0], [0, 0, 1], prof, { ...o, open: true });
      return;
    }
    this.prism(b, A, B, [-dy, dx, 0], [0, 0, 1], chamRect(hw, hd, c), o);
  }

  /** Floor unit (tile / board top): top quad + chamfer strips + corner tris, no hidden sides. */
  tileTop(b, x0, z0, x1, z1, y, c, o = {}) {
    const col = o.col || [1, 1, 1], k = o.edgeK ?? 1.05, ce = [col[0] * k, col[1] * k, col[2] * k];
    const uO = o.uOff || 0, vO = o.vOff || 0, gz = o.grain === 'z';
    const uv = (x, z) => (gz ? [z + uO, x + vO] : [x + uO, z + vO]);
    const yb = y - c * 1.1;
    const A = [x0 + c, y, z0 + c], Bq = [x1 - c, y, z0 + c], Cq = [x1 - c, y, z1 - c], Dq = [x0 + c, y, z1 - c];
    this.face(b, [A, Bq, Cq, Dq], [0, 1, 0], [A, Bq, Cq, Dq].map((p) => uv(p[0], p[2])), col);
    const a0 = [x0 + c, yb, z0], b0 = [x1 - c, yb, z0], b1 = [x1, yb, z0 + c], c1 = [x1, yb, z1 - c], c2 = [x1 - c, yb, z1], d2 = [x0 + c, yb, z1], d3 = [x0, yb, z1 - c], a3 = [x0, yb, z0 + c];
    const q = (P, n) => this.face(b, P, n, P.map((p) => uv(p[0], p[2])), ce);
    q([A, Bq, b0, a0], [0, 0.7, -0.7]); q([Bq, Cq, c1, b1], [0.7, 0.7, 0]); q([Cq, Dq, d2, c2], [0, 0.7, 0.7]); q([Dq, A, a3, d3], [-0.7, 0.7, 0]);
    q([A, a0, a3], [-0.5, 0.7, -0.5]); q([Bq, b1, b0], [0.5, 0.7, -0.5]); q([Cq, c2, c1], [0.5, 0.7, 0.5]); q([Dq, d3, d2], [-0.5, 0.7, 0.5]);
  }

  /**
   * r3 floor unit with a subdivided, height-mapped top (tilt / lippage / wear dish / chipped corners), worn arrises
   * and per-vertex colour + glow (the floors use glow.x as a polish / roughness factor).
   * xs, zs: increasing grid coordinates INCLUDING the chamfer insets (first = x0 + c, last = x1 - c).
   * o: { h(x,z) -> top y, col(x,z) -> [r,g,b], glow(x,z) -> [gx,gy], c (arris), edgeK, grain:'x'|'z', uOff, vOff }
   */
  tileGrid(b, x0, z0, x1, z1, xs, zs, o) {
    const c = o.c ?? 0.002, k = o.edgeK ?? 1.0;
    const uO = o.uOff || 0, vO = o.vOff || 0, gz = o.grain === 'z';
    const uv = o.uv || ((x, z) => (gz ? [z + uO, x + vO] : [x + uO, z + vO]));   // r3 s4: o.uv(x, z) -> [u, v] override
    const H = o.h, COL = o.col, GL = o.glow || (() => [1, 1]);
    const P = (x, z) => [x, H(x, z), z];
    const nrm = (Q) => {
      const ax = Q[1][0] - Q[0][0], ay = Q[1][1] - Q[0][1], az = Q[1][2] - Q[0][2];
      const bx = Q[2][0] - Q[0][0], by = Q[2][1] - Q[0][1], bz = Q[2][2] - Q[0][2];
      let n = [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx];
      if (n[1] < 0) n = n.map((v) => -v);
      const L = Math.hypot(n[0], n[1], n[2]) || 1; return n.map((v) => v / L);
    };
    const emit = (Q, n, edge) => {
      const cols = Q.map((p) => { const cc = COL(p[0], p[2]); return edge ? [cc[0] * k, cc[1] * k, cc[2] * k] : cc; });
      this.face(b, Q, n, Q.map((p) => uv(p[0], p[2])), cols, null, Q.map((p) => GL(p[0], p[2])));
    };
    // top grid: two triangles per cell, each with its own flat normal (chips / tilt read crisply)
    for (let i = 0; i < xs.length - 1; i++) for (let j = 0; j < zs.length - 1; j++) {
      const A = P(xs[i], zs[j]), B = P(xs[i + 1], zs[j]), C = P(xs[i + 1], zs[j + 1]), D = P(xs[i], zs[j + 1]);
      emit([A, B, C], nrm([A, B, C]), false);
      emit([A, C, D], nrm([A, C, D]), false);
    }
    // arris strips: from the top border down/out to the joint (y - c*1.1 below the local top)
    const down = c * 1.1;
    const strip = (pts, out, nOut) => {
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i], bq = pts[i + 1];
        const A2 = [a[0] + out[0] * c, a[1] - down, a[2] + out[1] * c], B2 = [bq[0] + out[0] * c, bq[1] - down, bq[2] + out[1] * c];
        emit([a, bq, B2, A2], [nOut[0] * 0.7, 0.7, nOut[1] * 0.7], true);
      }
    };
    const rowA = xs.map((x) => P(x, zs[0])), rowB = xs.map((x) => P(x, zs[zs.length - 1]));
    const colA = zs.map((z) => P(xs[0], z)), colB = zs.map((z) => P(xs[xs.length - 1], z));
    strip(rowA, [0, -1], [0, -1]); strip(rowB, [0, 1], [0, 1]);
    strip(colA, [-1, 0], [-1, 0]); strip(colB, [1, 0], [1, 0]);
    // corner triangles
    for (const [p, sx, sz] of [[rowA[0], -1, -1], [rowA[rowA.length - 1], 1, -1], [rowB[rowB.length - 1], 1, 1], [rowB[0], -1, 1]]) {
      const ax = [p[0] + sx * c, p[1] - down, p[2]], az = [p[0], p[1] - down, p[2] + sz * c];
      emit([p, ax, az], [sx * 0.5, 0.7, sz * 0.5], true);
    }
    void x0; void z0; void x1; void z1;
  }

  /** Axis-aligned chamfered box (all edges). grain: 'x'|'y'|'z' (U axis). skip: string of faces e.g. 'ny,pz'. */
  box(b, x0, y0, z0, x1, y1, z1, o = {}) {
    if (x1 < x0) [x0, x1] = [x1, x0];
    if (y1 < y0) [y0, y1] = [y1, y0];
    if (z1 < z0) [z0, z1] = [z1, z0];
    const h = [(x1 - x0) / 2, (y1 - y0) / 2, (z1 - z0) / 2];
    const C = [(x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2];
    let c = o.c ?? 0.003;
    c = Math.min(c, h[0] * 0.48, h[1] * 0.48, h[2] * 0.48);
    if (c < 2e-4) c = 0;
    const g = o.grain === 'y' ? 1 : o.grain === 'z' ? 2 : 0;
    const col = o.col || [1, 1, 1];
    const edgeK = o.edgeK ?? this.edgeK ?? 1.1;   // r5: builder-wide default (joinery: duller chamfers, arch#19)
    const ce = [col[0] * edgeK, col[1] * edgeK, col[2] * edgeK];
    const uO = o.uOff || 0, vO = o.vOff || 0;
    const skip = o.skip || '';
    const pt = (q) => [C[0] + q[0], C[1] + q[1], C[2] + q[2]];
    const uvOf = (q, k) => { // q local offset; k = normal axis
      const P = [C[0] + q[0], C[1] + q[1], C[2] + q[2]];
      let ua, va;
      if (g !== k) { ua = g; va = [0, 1, 2].find((a) => a !== g && a !== k); }
      else { ua = (k + 1) % 3; va = (k + 2) % 3; }
      return [P[ua] + uO, P[va] + vO];
    };
    const names = [['nx', 'px'], ['ny', 'py'], ['nz', 'pz']];
    // r3b: o.seg (m) subdivides the faces running along the grain axis, so per-vertex wear / dirt can vary along a member
    const seg = o.seg || 0;
    const emitQ = (Q, nn, uvq, cc) => {
      let lo = Infinity, hi = -Infinity;
      if (seg) for (const q of Q) { lo = Math.min(lo, q[g]); hi = Math.max(hi, q[g]); }
      const N = seg ? Math.ceil((hi - lo) / seg - 0.2) : 1;
      if (N <= 1) { this.face(b, Q.map(pt), nn, Q.map(uvq), cc); return; }
      for (let si = 0; si < N; si++) {
        const a = lo + (hi - lo) * si / N, bb = lo + (hi - lo) * (si + 1) / N;
        const Qs = Q.map((q) => { const r = q.slice(); r[g] = (q[g] - lo) < (hi - q[g]) ? a : bb; return r; });
        this.face(b, Qs.map(pt), nn, Qs.map(uvq), cc);
      }
    };
    // main faces
    for (let k = 0; k < 3; k++) for (const s of [-1, 1]) {
      if (skip.includes(names[k][s > 0 ? 1 : 0])) continue;
      const i = (k + 1) % 3, j = (k + 2) % 3;
      const pts = [];
      for (const [si, sj] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        const q = [0, 0, 0]; q[k] = s * h[k]; q[i] = si * (h[i] - c); q[j] = sj * (h[j] - c); pts.push(q);
      }
      const nn = [0, 0, 0]; nn[k] = s;
      emitQ(pts, nn, (q) => uvOf(q, k), col);
    }
    if (c === 0) return;
    // edge bevels
    for (let k = 0; k < 3; k++) for (let l = k + 1; l < 3; l++) {
      const m = 3 - k - l;
      for (const sk of [-1, 1]) for (const sl of [-1, 1]) {
        const pts = [];
        for (const sm of [-1, 1]) {
          const q1 = [0, 0, 0]; q1[k] = sk * h[k]; q1[l] = sl * (h[l] - c); q1[m] = sm * (h[m] - c);
          const q2 = [0, 0, 0]; q2[k] = sk * (h[k] - c); q2[l] = sl * h[l]; q2[m] = sm * (h[m] - c);
          pts.push(q1, q2);
        }
        const quad = [pts[0], pts[1], pts[3], pts[2]];
        const nn = [0, 0, 0]; nn[k] = sk * 0.7071; nn[l] = sl * 0.7071;
        emitQ(quad, nn, (q) => uvOf(q, g === m ? k : m), ce);
      }
    }
    // corners
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
      const s = [sx, sy, sz];
      const tri = [0, 1, 2].map((k) => { const q = [0, 0, 0]; for (let a = 0; a < 3; a++) q[a] = s[a] * (a === k ? h[a] : h[a] - c); return q; });
      this.face(b, tri.map(pt), [sx * 0.577, sy * 0.577, sz * 0.577], tri.map((q) => uvOf(q, 0)), ce);
    }
  }

  /** Flat quad in local XY plane at depth z facing +z (or -z if back). Subdivided nx*ny. */
  plane(b, x0, y0, x1, y1, z, o = {}) {
    const nx = o.nx || 1, ny = o.ny || 1;
    const nrm = o.back ? [0, 0, -1] : [0, 0, 1];
    const col = o.col || [1, 1, 1];
    const uvf = o.uvf || ((x, y) => [x, y]);
    const uv1f = o.uv1f || null, glowf = o.glowf || null;
    for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) {
      const xa = x0 + (x1 - x0) * i / nx, xb = x0 + (x1 - x0) * (i + 1) / nx;
      const ya = y0 + (y1 - y0) * j / ny, yb = y0 + (y1 - y0) * (j + 1) / ny;
      const pts = [[xa, ya, z], [xb, ya, z], [xb, yb, z], [xa, yb, z]];
      this.face(b, pts, nrm, pts.map((p) => uvf(p[0], p[1])), col, uv1f ? pts.map((p) => uv1f(p[0], p[1])) : null,
        glowf ? pts.map((p) => glowf(p[0], p[1])) : null);
    }
  }

  /** Extrude a 2D polygon profile given in the local (Z,Y) plane along X from x0 to x1 (sides + caps). */
  extrudeX(b, prof, x0, x1, o = {}) {
    const col = o.col || [1, 1, 1];
    const n = prof.length;
    // signed area for orientation
    let area = 0; for (let i = 0; i < n; i++) { const p = prof[i], q = prof[(i + 1) % n]; area += p[0] * q[1] - q[0] * p[1]; }
    const sgn = area > 0 ? 1 : -1;
    for (let i = 0; i < n; i++) {
      const p = prof[i], q = prof[(i + 1) % n];
      const dz = q[0] - p[0], dy = q[1] - p[1]; const L = Math.hypot(dz, dy); if (L < 1e-7) continue;
      // outward normal in (z,y): for CCW polygon, outward = (dy, -dz)
      const nz = sgn * dy / L, ny = -sgn * dz / L;
      const pts = [[x0, p[1], p[0]], [x1, p[1], p[0]], [x1, q[1], q[0]], [x0, q[1], q[0]]];
      const horiz = Math.abs(ny) > 0.7;
      this.face(b, pts, [0, ny, nz], pts.map((v) => horiz ? [v[0], v[2]] : [v[0], v[1]]), col);
    }
    if (o.caps !== false) {
      // ear-free fan is fine for the convex-ish profiles we use; triangulate with ShapeUtils for safety
      const tris = THREE.ShapeUtils.triangulateShape(prof.map((p) => new THREE.Vector2(p[0], p[1])), []);
      for (const [x, sgnX] of [[x0, -1], [x1, 1]]) for (const t of tris) {
        const pts = t.map((i) => [x, prof[i][1], prof[i][0]]);
        this.face(b, pts, [sgnX, 0, 0], pts.map((v) => [v[2], v[1]]), col);
      }
    }
  }

  /** Extrude a 2D polygon given in the local (X,Y) plane along Z from z0 to z1 (boards with shaped edges). */
  extrudeZ(b, prof, z0, z1, o = {}) {
    const col = o.col || [1, 1, 1];
    const n = prof.length;
    let area = 0; for (let i = 0; i < n; i++) { const p = prof[i], q = prof[(i + 1) % n]; area += p[0] * q[1] - q[0] * p[1]; }
    const sgn = area > 0 ? 1 : -1;
    const uO = o.uOff || 0, vO = o.vOff || 0;
    for (let i = 0; i < n; i++) {
      const p = prof[i], q = prof[(i + 1) % n];
      const dx = q[0] - p[0], dy = q[1] - p[1]; const L = Math.hypot(dx, dy); if (L < 1e-7) continue;
      const nx = sgn * dy / L, ny = -sgn * dx / L;
      const pts = [[p[0], p[1], z0], [q[0], q[1], z0], [q[0], q[1], z1], [p[0], p[1], z1]];
      this.face(b, pts, [nx, ny, 0], pts.map((v) => [v[0] + uO, v[2] + v[1] + vO]), col);
    }
    const tris = THREE.ShapeUtils.triangulateShape(prof.map((p) => new THREE.Vector2(p[0], p[1])), []);
    for (const [z, sz] of [[z0, -1], [z1, 1]]) for (const t of tris) {
      const pts = t.map((i) => [prof[i][0], prof[i][1], z]);
      this.face(b, pts, [0, 0, sz], pts.map((v) => [v[0] + uO, v[1] + vO]), col);
    }
  }

  /**
   * Stone slab with a subdivided, displaced top (traffic wear) and a rounded top arris.
   * Plan x0..x1 / z0..z1, bottom y0, top y1. o: { c (arris), nx, nz, dish(x,z)->dy, col, grain:'x'|'z', uOff, vOff, edgeK }
   * r3: o.chip = { seed, amt }: irregular hand-dressed arrises (a wavering bevel + conchoidal bites, see chipProfile;
   *     subdivide finely along the edges: nx / nz ~ 2-3 cm); o.pol(x,z) -> polish factor for buckets with a glow slot.
   */
  slab(b, x0, y0, z0, x1, y1, z1, o = {}) {
    const c = o.c ?? 0.018, nx = o.nx ?? 8, nz = o.nz ?? 3;
    const dish = o.dish || (() => 0);
    const pol = o.pol || null;
    const col = o.col || [1, 1, 1], edgeK = o.edgeK ?? 1.06;
    const ce = [col[0] * edgeK, col[1] * edgeK, col[2] * edgeK];
    const uO = o.uOff || 0, vO = o.vOff || 0;
    const gx = o.grain === 'z';
    const uv = (x, y, z, k) => { // k: 'top' | 'x' (face normal along x) | 'z'
      if (k === 'top') return gx ? [z + uO, x + vO] : [x + uO, z + vO];
      if (k === 'x') return [z + uO, y + vO];
      return [x + uO, y + vO];
    };
    const ix0 = x0 + c, ix1 = x1 - c, iz0 = z0 + c, iz1 = z1 - c;
    const X = (i) => ix0 + (ix1 - ix0) * i / nx, Z = (j) => iz0 + (iz1 - iz0) * j / nz;
    // chip profiles per edge (0 = z0 row, 1 = z1 row, 2 = x0 column, 3 = x1 column), s = distance along the edge
    const ch = o.chip ? [0, 1, 2, 3].map((e) => chipProfile((o.chip.seed || 0) * 4 + e, e < 2 ? x1 - x0 : z1 - z0, o.chip.amt ?? 1)) : null;
    const NO = { wIn: 0, dIn: 0, dOut: 0 };
    const cp = (e, s) => (ch ? ch[e](s) : NO);
    const T = (i, j) => {
      let x = X(i), z = Z(j), dy = 0;
      if (ch) {
        if (j === 0) { const q = cp(0, x - x0); z += q.wIn; dy = Math.max(dy, q.dIn); }
        if (j === nz) { const q = cp(1, x - x0); z -= q.wIn; dy = Math.max(dy, q.dIn); }
        if (i === 0) { const q = cp(2, z - z0); x += q.wIn; dy = Math.max(dy, q.dIn); }
        if (i === nx) { const q = cp(3, z - z0); x -= q.wIn; dy = Math.max(dy, q.dIn); }
      }
      return [x, y1 + dish(x, z) - dy, z];
    };
    const fn = (P, hint) => { // flat normal from points, oriented to hint
      const ax = P[1][0] - P[0][0], ay = P[1][1] - P[0][1], az = P[1][2] - P[0][2];
      const bx = P[2][0] - P[0][0], by = P[2][1] - P[0][1], bz = P[2][2] - P[0][2];
      let n = [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx];
      const L = Math.hypot(n[0], n[1], n[2]) || 1; n = n.map((v) => v / L);
      if (n[0] * hint[0] + n[1] * hint[1] + n[2] * hint[2] < 0) n = n.map((v) => -v);
      return n;
    };
    const gl = (P) => (pol ? P.map((p) => [pol(p[0], p[2]), 0]) : null);
    // top grid (two flat triangles per cell when chipped, so bites read as crisp facets)
    for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) {
      const P = [T(i, j), T(i + 1, j), T(i + 1, j + 1), T(i, j + 1)];
      if (ch) {
        for (const Q of [[P[0], P[1], P[2]], [P[0], P[2], P[3]]]) this.face(b, Q, fn(Q, [0, 1, 0]), Q.map((p) => uv(p[0], p[1], p[2], 'top')), col, null, gl(Q));
      } else this.face(b, P, fn(P, [0, 1, 0]), P.map((p) => uv(p[0], p[1], p[2], 'top')), col, null, gl(P));
    }
    // arris strips + sides along the four edges (fresh, paler stone where a bite went deep)
    const ys = y1 - c;
    const yo = (e, s) => ys - cp(e, s).dOut;
    // chipped stones: a weathered, rounded arris (two facets, grimy rather than bright) and only faintly paler bites
    const cc = ch ? col.map((v) => v * 0.97) : ce;
    const fresh = (y) => { const k = 0.97 + 1.6 * Math.max(0, ys - y - 0.004); return [col[0] * k, col[1] * k, col[2] * k * 0.995]; };
    const edge = (pts, outer, nrm, k) => { // pts: inner top points along the edge; outer(p) -> outer top point
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i], bq = pts[i + 1], A = outer(a), Bq = outer(bq);
        if (ch) {
          const mid = (p, q) => [(p[0] + q[0]) / 2 + nrm[0] * c * 0.21, (p[1] + q[1]) / 2 + c * 0.21, (p[2] + q[2]) / 2 + nrm[2] * c * 0.21];
          const ma = mid(a, A), mb = mid(bq, Bq);
          const P1 = [a, bq, mb, ma], P2 = [ma, mb, Bq, A];
          this.face(b, P1, fn(P1, [nrm[0] * 0.5, 1, nrm[2] * 0.5]), P1.map((p) => uv(p[0], p[1], p[2], k)), cc);
          this.face(b, P2, fn(P2, [nrm[0], 0.5, nrm[2]]), P2.map((p) => uv(p[0], p[1], p[2], k)), [cc, cc, fresh(Bq[1]), fresh(A[1])]);
        } else {
          const P = [a, bq, Bq, A];
          this.face(b, P, fn(P, [nrm[0], 1, nrm[2]]), P.map((p) => uv(p[0], p[1], p[2], k)), ce);
        }
        const S = [A, Bq, [Bq[0], y0, Bq[2]], [A[0], y0, A[2]]];
        this.face(b, S, nrm, S.map((p) => uv(p[0], p[1], p[2], k)), col);
      }
    };
    const rowZ0 = [], rowZ1 = [], colX0 = [], colX1 = [];
    for (let i = 0; i <= nx; i++) { rowZ0.push(T(i, 0)); rowZ1.push(T(i, nz)); }
    for (let j = 0; j <= nz; j++) { colX0.push(T(0, j)); colX1.push(T(nx, j)); }
    edge(rowZ0, (p) => [p[0], yo(0, p[0] - x0), z0], [0, 0, -1], 'z');
    edge(rowZ1, (p) => [p[0], yo(1, p[0] - x0), z1], [0, 0, 1], 'z');
    edge(colX0, (p) => [x0, yo(2, p[2] - z0), p[2]], [-1, 0, 0], 'x');
    edge(colX1, (p) => [x1, yo(3, p[2] - z0), p[2]], [1, 0, 0], 'x');
    // corner pieces: arris triangles + vertical corner slivers (sides stop at the inner points)
    const corners = [[0, 0, -1, -1], [nx, 0, 1, -1], [nx, nz, 1, 1], [0, nz, -1, 1]];
    for (const [i, j, sx, sz] of corners) {
      const p = T(i, j);
      const yX = yo(sx < 0 ? 2 : 3, p[2] - z0), yZ = yo(sz < 0 ? 0 : 1, p[0] - x0), yC = Math.min(yX, yZ);
      const ax = [sx < 0 ? x0 : x1, yX, p[2]], az = [p[0], yZ, sz < 0 ? z0 : z1], co = [sx < 0 ? x0 : x1, yC, sz < 0 ? z0 : z1];
      const P1 = [p, ax, co], P2 = [p, co, az];
      this.face(b, P1, fn(P1, [sx, 1, sz]), P1.map((q) => uv(q[0], q[1], q[2], 'top')), ce);
      this.face(b, P2, fn(P2, [sx, 1, sz]), P2.map((q) => uv(q[0], q[1], q[2], 'top')), ce);
      const Sx = [ax, co, [co[0], y0, co[2]], [ax[0], y0, ax[2]]];
      this.face(b, Sx, [sx, 0, 0], Sx.map((q) => uv(q[0], q[1], q[2], 'x')), col);
      const Sz = [az, co, [co[0], y0, co[2]], [az[0], y0, az[2]]];
      this.face(b, Sz, [0, 0, sz], Sz.map((q) => uv(q[0], q[1], q[2], 'z')), col);
    }
  }

  /** Round rod (octagonal) between two local points. */
  rod(b, A, B, r, o = {}) {
    const d = new THREE.Vector3(B[0] - A[0], B[1] - A[1], B[2] - A[2]).normalize();
    const up = Math.abs(d.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
    const S = new THREE.Vector3().crossVectors(d, up).normalize(), T = new THREE.Vector3().crossVectors(S, d).normalize();
    const prof = []; const n = o.n || 8;
    for (let i = 0; i < n; i++) { const a = (i / n) * Math.PI * 2; prof.push([Math.cos(a) * r, Math.sin(a) * r]); }
    this.prism(b, A, B, S.toArray(), T.toArray(), prof, { ...o, chamferMask: prof.map(() => false), capA: o.caps, capB: o.caps });
  }

  /** Append an existing BufferGeometry (positions/normals/uv) transformed by the current matrix. */
  geom(b0, g, col = [1, 1, 1], uvOff = null) {
    const gg = g.index ? g.toNonIndexed() : g;
    const P = gg.attributes.position, N = gg.attributes.normal, U = gg.attributes.uv;
    const flip = this.M.determinant() < 0;
    for (let i0 = 0; i0 < P.count; i0++) {
      const i = flip ? (i0 - (i0 % 3)) + (2 - (i0 % 3)) : i0;
      _a.fromBufferAttribute(P, i).applyMatrix4(this.M);
      _b.fromBufferAttribute(N, i).applyMatrix3(this.N).normalize();
      const b = b0.pick ? b0.pick(_b) : b0;
      b.p.push(_a.x, _a.y, _a.z); b.n.push(_b.x, _b.y, _b.z);
      b.uv.push((U ? U.getX(i) : 0) + (uvOff ? uvOff[0] : 0), (U ? U.getY(i) : 0) + (uvOff ? uvOff[1] : 0));
      let c = typeof col === 'function' ? col(N.getX(i), N.getY(i), N.getZ(i)) : col;
      c = this.shade ? this.shade(_a, _b, c) : c;
      b.c.push(c[0], c[1], c[2]);
      if (b.uv1) b.uv1.push(0, 0);
      if (b.glow) b.glow.push(1, 1);
      if (b.slab) b.slab.push(this.slabV);
    }
  }
}

/** Chamfered rectangle profile (8 pts, or 4 if c==0), CCW. */
const hsh1 = (n) => { const v = Math.sin(n * 12.9898 + 78.233) * 43758.5453; return v - Math.floor(v); };
const vn1 = (x, sd) => { const i = Math.floor(x), f = x - i, u = f * f * (3 - 2 * f); return hsh1(i * 1.731 + sd * 19.19) * (1 - u) + hsh1((i + 1) * 1.731 + sd * 19.19) * u; };
/**
 * r3: irregular arris along a dressed stone edge of length len (m): a wavering bevel plus a few conchoidal bites
 * (2-8 cm long, steep-walled). Returns s -> { wIn (inward shift of the top border), dIn (top border drop),
 * dOut (extra drop of the bevel's lower edge on the face) } in metres; amt scales everything (0 = clean).
 */
export function chipProfile(seed, len, amt = 1) {
  const nB = Math.floor(len * (0.6 + 1.4 * hsh1(seed * 3.1 + 0.7)) * amt + hsh1(seed * 5.3 + 0.1));
  const bites = [];
  for (let k = 0; k < nB; k++) bites.push({ s: hsh1(seed * 7.7 + k * 3.3) * len, w: 0.022 + 0.06 * hsh1(seed * 9.1 + k * 5.7), d: 0.45 + 0.55 * hsh1(seed * 4.9 + k * 2.1) });
  return (s) => {
    const n = 0.6 * vn1(s / 0.05, seed) + 0.4 * vn1(s / 0.014, seed + 7);
    let bt = 0;
    for (const B of bites) { const t = Math.abs(s - B.s) / (B.w / 2); if (t < 1) bt = Math.max(bt, B.d * (1 - t ** 3)); }
    return { wIn: amt * (0.0035 * n + 0.016 * bt), dIn: amt * 0.0015 * bt, dOut: amt * (0.006 * (n - 0.35) + 0.016 * bt) };
  };
}

export function chamRect(hw, hd, c) {
  if (c <= 1e-5) return [[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]];
  return [[-hw + c, -hd], [hw - c, -hd], [hw, -hd + c], [hw, hd - c], [hw - c, hd], [-hw + c, hd], [-hw, hd - c], [-hw, -hd + c]];
}

/** Rectangle subtraction: a - b, both [x0,z0,x1,z1]. Returns array of rects. */
export function rectSub(a, b) {
  if (b[0] >= a[2] || b[2] <= a[0] || b[1] >= a[3] || b[3] <= a[1]) return [a];
  const out = [];
  if (b[1] > a[1]) out.push([a[0], a[1], a[2], b[1]]);
  if (b[3] < a[3]) out.push([a[0], b[3], a[2], a[3]]);
  const z0 = Math.max(a[1], b[1]), z1 = Math.min(a[3], b[3]);
  if (b[0] > a[0]) out.push([a[0], z0, b[0], z1]);
  if (b[2] < a[2]) out.push([b[2], z0, a[2], z1]);
  return out;
}
export function rectSubAll(rects, holes) {
  let cur = rects;
  for (const h of holes) { const nx = []; for (const r of cur) nx.push(...rectSub(r, h)); cur = nx; }
  return cur;
}

/** Routes faces to an exterior or interior bucket by world normal (dot with `inDir` > thr -> interior). */
export class Split {
  constructor(ext, int, inDir, thr = 0.5) { this.ext = ext; this.int = int; this.d = inDir; this.thr = thr; }
  pick(n) { return (n.x * this.d[0] + n.y * this.d[1] + n.z * this.d[2]) > this.thr ? this.int : this.ext; }
}

export const rotY = (a) => new THREE.Matrix4().makeRotationY(a);
export const trans = (x, y, z) => new THREE.Matrix4().makeTranslation(x, y, z);
export const mul = (...ms) => ms.reduce((acc, m) => acc.multiply(m), new THREE.Matrix4());
