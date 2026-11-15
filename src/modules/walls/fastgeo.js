// Fast indexed geometry accumulator (typed arrays, growable) for the large borrowed-scenery town.
// Attributes: position, normal, uv (+ optional vertex colour). Colour convention for the tile material:
// (r, g, b) = (tint*(1+warm), tint, moss affinity) — see materials.js (tile colour decode).
import * as THREE from 'three';

export class Acc {
  constructor(color = true, cap = 4096) {
    this.hasColor = color;
    this.cap = cap; this.nv = 0; this.ni = 0;
    this.P = new Float32Array(cap * 3); this.N = new Float32Array(cap * 3); this.U = new Float32Array(cap * 2);
    this.C = color ? new Float32Array(cap * 3) : null;
    this.I = new Uint32Array(cap * 3);
    this.col = [1, 1, 1];
  }
  _growV(n) {
    if (this.nv + n <= this.cap) return;
    let c = this.cap; while (c < this.nv + n) c *= 2;
    const g = (a, k) => { const b = new Float32Array(c * k); b.set(a); return b; };
    this.P = g(this.P, 3); this.N = g(this.N, 3); this.U = g(this.U, 2); if (this.C) this.C = g(this.C, 3);
    this.cap = c;
  }
  _growI(n) {
    if (this.ni + n <= this.I.length) return;
    let c = this.I.length; while (c < this.ni + n) c *= 2;
    const b = new Uint32Array(c); b.set(this.I); this.I = b;
  }
  /** add vertex, returns index */
  v(x, y, z, nx, ny, nz, u, w, col) {
    this._growV(1);
    const i = this.nv++, i3 = i * 3;
    this.P[i3] = x; this.P[i3 + 1] = y; this.P[i3 + 2] = z;
    this.N[i3] = nx; this.N[i3 + 1] = ny; this.N[i3 + 2] = nz;
    this.U[i * 2] = u; this.U[i * 2 + 1] = w;
    if (this.C) { const c = col || this.col; this.C[i3] = c[0]; this.C[i3 + 1] = c[1]; this.C[i3 + 2] = c[2]; }
    return i;
  }
  tri(a, b, c) { this._growI(3); this.I[this.ni++] = a; this.I[this.ni++] = b; this.I[this.ni++] = c; }
  quadIdx(a, b, c, d) { this.tri(a, b, c); this.tri(a, c, d); }
  /** flat quad from 4 points (CCW seen from the front), uvs optional [[u,v]x4] */
  fquad(p0, p1, p2, p3, uv, col) {
    const ax = p1[0] - p0[0], ay = p1[1] - p0[1], az = p1[2] - p0[2];
    const bx = p3[0] - p0[0], by = p3[1] - p0[1], bz = p3[2] - p0[2];
    let nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
    const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
    const U = uv || [[0, 0], [1, 0], [1, 1], [0, 1]];
    const a = this.v(p0[0], p0[1], p0[2], nx, ny, nz, U[0][0], U[0][1], col);
    const b = this.v(p1[0], p1[1], p1[2], nx, ny, nz, U[1][0], U[1][1], col);
    const c = this.v(p2[0], p2[1], p2[2], nx, ny, nz, U[2][0], U[2][1], col);
    const d = this.v(p3[0], p3[1], p3[2], nx, ny, nz, U[3][0], U[3][1], col);
    this.quadIdx(a, b, c, d);
  }
  ftri(p0, p1, p2, uv, col) {
    const ax = p1[0] - p0[0], ay = p1[1] - p0[1], az = p1[2] - p0[2];
    const bx = p2[0] - p0[0], by = p2[1] - p0[1], bz = p2[2] - p0[2];
    let nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
    const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
    const U = uv || [[0, 0], [1, 0], [0.5, 1]];
    const a = this.v(p0[0], p0[1], p0[2], nx, ny, nz, U[0][0], U[0][1], col);
    const b = this.v(p1[0], p1[1], p1[2], nx, ny, nz, U[1][0], U[1][1], col);
    const c = this.v(p2[0], p2[1], p2[2], nx, ny, nz, U[2][0], U[2][1], col);
    this.tri(a, b, c);
  }
  /** axis-aligned-in-local-frame box given a transform T(x,y,z)->[wx,wy,wz] (rigid, yaw only) and normal rot R(nx,nz) */
  box(T, R, x0, x1, y0, y1, z0, z1, col, faces = 63) {
    const P = (x, y, z) => T(x, y, z);
    // faces bitmask: 1 +x, 2 -x, 4 +y, 8 -y, 16 +z, 32 -z
    if (faces & 16) this.fquad(P(x0, y0, z1), P(x1, y0, z1), P(x1, y1, z1), P(x0, y1, z1), [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], col);
    if (faces & 32) this.fquad(P(x1, y0, z0), P(x0, y0, z0), P(x0, y1, z0), P(x1, y1, z0), [[-x1, y0], [-x0, y0], [-x0, y1], [-x1, y1]], col);
    if (faces & 1) this.fquad(P(x1, y0, z1), P(x1, y0, z0), P(x1, y1, z0), P(x1, y1, z1), [[-z1, y0], [-z0, y0], [-z0, y1], [-z1, y1]], col);
    if (faces & 2) this.fquad(P(x0, y0, z0), P(x0, y0, z1), P(x0, y1, z1), P(x0, y1, z0), [[z0, y0], [z1, y0], [z1, y1], [z0, y1]], col);
    if (faces & 4) this.fquad(P(x0, y1, z1), P(x1, y1, z1), P(x1, y1, z0), P(x0, y1, z0), [[x0, -z1], [x1, -z1], [x1, -z0], [x0, -z0]], col);
    if (faces & 8) this.fquad(P(x0, y0, z0), P(x1, y0, z0), P(x1, y0, z1), P(x0, y0, z1), [[x0, z0], [x1, z0], [x1, z1], [x0, z1]], col);
    void R;
  }
  get triangles() { return this.ni / 3; }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.P.slice(0, this.nv * 3), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(this.N.slice(0, this.nv * 3), 3));
    g.setAttribute('uv', new THREE.BufferAttribute(this.U.slice(0, this.nv * 2), 2));
    if (this.C) g.setAttribute('color', new THREE.BufferAttribute(this.C.slice(0, this.nv * 3), 3));
    g.setIndex(new THREE.BufferAttribute(this.I.slice(0, this.ni), 1));
    g.computeBoundingSphere(); g.computeBoundingBox();
    return g;
  }
}
