// Procedural tree skeleton growth: stems (polylines with radii), recursive branching with
// phyllotaxis, tropisms (gravi-/photo-), gnarl wobble, lumpy crown envelopes (apical control /
// pruning), and leaf-card placement records. Geometry is built later in mesh.js.
import * as THREE from 'three';
import { rng, noise, clamp, lerp, smoothstep } from '../../core/util.js';

export const DEG = Math.PI / 180;
export const UP = new THREE.Vector3(0, 1, 0);
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3(), _d = new THREE.Vector3();

/** Orthonormal basis (N,B) perpendicular to unit T. */
export function basis(T, N, B) {
  if (Math.abs(T.y) < 0.92) N.crossVectors(T, UP).normalize(); else N.crossVectors(T, _a.set(1, 0, 0)).normalize();
  B.crossVectors(T, N).normalize();
}

export class Stem {
  constructor(lvl, parent) {
    this.lvl = lvl; this.parent = parent || null;
    this.pts = []; this.rad = []; this.cum = [0]; this.len = 0;
    this.pl0 = 0; this.tParent = 0;
    this.trunk = null;     // {flare, butt, roots, bump, flute, twist} for trunks
    this.clump = null;     // centre used to bend leaf normals (sub-crown)
    this.noRender = false;
    this.uvOff = 0;
  }
  finish() {
    this.cum = [0];
    for (let i = 1; i < this.pts.length; i++) this.cum.push(this.cum[i - 1] + this.pts[i].distanceTo(this.pts[i - 1]));
    this.len = this.cum[this.cum.length - 1] || 1e-4;
  }
  _seg(t) {
    const s = clamp(t, 0, 1) * this.len; const c = this.cum;
    let i = 0; while (i < c.length - 2 && c[i + 1] < s) i++;
    const f = (s - c[i]) / Math.max(1e-6, c[i + 1] - c[i]);
    return [i, clamp(f, 0, 1)];
  }
  at(t, out = new THREE.Vector3()) { const [i, f] = this._seg(t); return out.lerpVectors(this.pts[i], this.pts[i + 1], f); }
  tan(t, out = new THREE.Vector3()) { const [i] = this._seg(t); return out.subVectors(this.pts[i + 1], this.pts[i]).normalize(); }
  radAt(t) { const [i, f] = this._seg(t); return lerp(this.rad[i], this.rad[i + 1], f); }
  tip(out = new THREE.Vector3()) { return out.copy(this.pts[this.pts.length - 1]); }
}

export class TreeBuilder {
  /**
   * o: { pos:[x,y,z] base on the ground, H height, seed, lean:[dx,dz], ground(x,z), waterY, sp }
   */
  constructor(o) {
    this.sp = o.sp; this.H = o.H; this.seed = o.seed;
    this.base = new THREE.Vector3(...o.pos);
    this.r = rng(o.seed);
    this.ground = o.ground; this.waterY = o.waterY ?? -10;
    this.isWater = o.isWater || (() => false);
    const l = o.lean || [0, 0];
    this.lean = new THREE.Vector3(l[0], 0, l[1]);
    this.leanAmt = this.lean.length();
    if (this.leanAmt > 1e-4) this.leanDir = this.lean.clone().normalize(); else this.leanDir = new THREE.Vector3(1, 0, 0);
    this.stems = []; this.leaves = []; this.pads = []; this.ribbons = [];
    this.env = null;
    this.minBarkR = 0.008;
    this.windStart = 1.5; this.windRange = this.H * 0.8;
    this.bend = 0.62;         // leaf normal bending toward crown normal
    this.trunkR = 0.1;        // for collision
    this.collide = true;
  }

  /** no-grow volume test; head-room rules do not apply right around the tree's own trunk (planters) */
  blocked(x, y, z, lvl = 99) {
    const near = Math.hypot(x - this.base.x, z - this.base.z) < 1.0 + this.trunkR;
    return this.blockFn(x, y, z, near ? -1e3 : this.base.y, lvl);
  }

  // ------------------------------------------------------------------ envelope
  setEnv(e) {
    this.env = { c: new THREE.Vector3(...e.c), rx: e.rx, rz: e.rz ?? e.rx, ryT: e.ryT, ryB: e.ryB ?? e.ryT, lump: e.lump ?? 0.15,
      s: [this.r() * 50, this.r() * 50, this.r() * 50] };
    // r3b de-perfection: no tree is symmetric. A separate random stream (the growth sequence is unchanged): the crown leans
    // 4-10 % of its radius to one side, its two horizontal radii differ by up to +-15 %, one shoulder rides higher.
    if (this.asym !== 0) {
      const ra = rng((this.seed * 7 + 13) >>> 0), k = this.asym ?? 1, E = this.env;
      const a = ra() * Math.PI * 2, sh = (0.04 + ra() * 0.06) * k;
      E.c.x += Math.cos(a) * sh * E.rx; E.c.z += Math.sin(a) * sh * E.rz;
      E.rx *= 1 + (ra() - 0.5) * 0.3 * k; E.rz *= 1 + (ra() - 0.5) * 0.3 * k;
      E.ryT *= 1 + (ra() - 0.5) * 0.12 * k; E.lump *= 1 + 0.35 * k;
    }
    return this.env;
  }
  envQ(p, out) {
    const e = this.env; const v = out.subVectors(p, e.c);
    v.x /= e.rx; v.z /= e.rz; v.y /= v.y > 0 ? e.ryT : e.ryB;
    return v;
  }
  envVal(p) {
    if (!this.env) return 0;
    const e = this.env; const q = this.envQ(p, _b); const L = q.length();
    if (L < 1e-5) return 0;
    const dx = q.x / L, dy = q.y / L, dz = q.z / L;
    const f = 1 + e.lump * (noise.noise3(dx * 1.4 + e.s[0], dy * 1.4 + e.s[1], dz * 1.4 + e.s[2]) + 0.5 * noise.noise3(dx * 3.1 + e.s[1], dy * 3.1 + e.s[2], dz * 3.1 + e.s[0]));
    return L / f;
  }
  envNormal(p, out = new THREE.Vector3()) {
    const e = this.env; const v = out.subVectors(p, e.c);
    const ry = v.y > 0 ? e.ryT : e.ryB;
    return out.set(v.x / (e.rx * e.rx), v.y / (ry * ry), v.z / (e.rz * e.rz)).normalize();
  }
  /** distance along d to where the ray LEAVES the envelope (rays starting below/outside first enter it) */
  rayEnv(p, d, maxD = 40) {
    if (!this.env) return maxD;
    const step = Math.max(0.08, Math.min(this.env.rx, this.env.ryT) * 0.05);
    let s = 0, inside = this.envVal(p) <= 1, entered = inside;
    while (s < maxD) {
      s += step; _c.copy(p).addScaledVector(d, s);
      const v = this.envVal(_c) <= 1;
      if (v) entered = true;
      else if (entered) return s;
      if (!entered && s > maxD * 0.5) break;
    }
    return entered ? s : 0.25;
  }

  outward(p, out = new THREE.Vector3()) {     // horizontal direction away from the tree's crown axis
    const c = this.env ? this.env.c : this.base;
    out.set(p.x - c.x, 0, p.z - c.z);
    const L = out.length(); if (L < 1e-4) return out.set(this.r() - 0.5, 0, this.r() - 0.5).normalize();
    return out.multiplyScalar(1 / L);
  }

  // ------------------------------------------------------------------ growth primitives
  /**
   * Grow one stem. o: { start, dir, len, r0, r1, lvl, parent, pl0, seg, trop, tropRamp, gnarl, gnarlF,
   *   lean (Vector3 per m), flat, steer, stopOut, floor(p)->y, attract (Vector3 per m), taper }
   */
  grow(o) {
    const st = new Stem(o.lvl ?? 0, o.parent);
    st.pl0 = o.pl0 ?? 0;
    const seg = o.seg ?? 0.25;
    const n = Math.max(2, Math.ceil(o.len / seg));
    const step = o.len / n;
    const p = o.start.clone(); const d = o.dir.clone().normalize();
    st.pts.push(p.clone());
    const sd = this.r() * 1000, gf = o.gnarlF ?? 0.55;
    let entered = !this.env || this.envVal(p) <= 1;
    for (let i = 1; i <= n; i++) {
      const s = i * step, u = i / n;
      const bk = Math.min(1, s / (o.r0 * 6 + 0.05));   // no kinks tighter than the stem's own thickness near its base
      if (o.gnarl) {
        const k = o.gnarl * step * bk;
        d.x += k * noise.noise2(sd, s * gf); d.y += 0.45 * k * noise.noise2(sd + 7.7, s * gf); d.z += k * noise.noise2(sd + 19.3, s * gf);
      }
      if (o.trop) d.y += o.trop * step * (o.tropRamp ? u * 2 : 1) * bk;
      if (o.lean) d.addScaledVector(o.lean, step * bk);
      if (o.attract) d.addScaledVector(o.attract, step * bk);
      if (o.flat) d.y -= d.y * Math.min(1, o.flat * step * bk);
      if (o.steer && this.env) {
        const e = this.envVal(p);
        if (e > 0.82 && e < 1.6) { _d.subVectors(this.env.c, p).normalize(); d.addScaledVector(_d, o.steer * (e - 0.82) * step * 3); }
      }
      d.normalize();
      p.addScaledVector(d, step);
      if (o.floor) { const fy = o.floor(p); if (p.y < fy) { p.y = fy; if (d.y < 0.1) { d.y = 0.1; d.normalize(); } } }
      if (this.blockFn && (o.lvl ?? 0) >= 1 && i > 1 && this.blocked(p.x, p.y, p.z, o.lvl ?? 0)) { st.pruned = true; break; }   // pruned (head room, buildings, walls)
      if (o.stopOut && this.env) {
        const ev = this.envVal(p);
        if (ev <= 1) entered = true;
        else if (entered && i > 1 && ev > (typeof o.stopOut === 'number' ? o.stopOut : 1.06)) break;
      }
      st.pts.push(p.clone());
    }
    st.finish();
    const r1 = o.r1 ?? o.r0 * 0.2, tp = o.taper ?? 1;
    for (let i = 0; i < st.pts.length; i++) {
      const t = st.cum[i] / st.len;
      st.rad.push(lerp(o.r0, r1, Math.pow(t, tp)));
    }
    st.uvOff = this.r() * 10;
    this.stems.push(st);
    return st;
  }

  /**
   * Spawn children along a parent. o: { n | dens, t0, t1, ang:[deg], rot (deg), rotJit, lenMode 'env'|'rel'|'abs',
   *   len:[a,b], minLen, maxLen, shape(t), r, rPow, rMin, rMax, r1, up, out, inward, seg, trop, tropRamp, gnarl, gnarlF,
   *   flat, flatDir, steer, stopOut, floor, taper, next (opts or fn(child)), onChild(child, t), filter(P, D) }
   */
  branch(parent, o) {
    const out = [];
    if (!parent._br) parent._br = o;   // fix2: remembered for clotheBareTails (species.js)
    const L = parent.len;
    let n;
    if (o.n !== undefined) n = Array.isArray(o.n) ? this.r.int(o.n[0], o.n[1]) : o.n;
    else n = Math.round((o.t1 - o.t0) * L * o.dens * (0.75 + 0.5 * this.r()));
    if (n <= 0) return out;
    let phi = this.r() * Math.PI * 2;
    const P = new THREE.Vector3(), T = new THREE.Vector3(), N = new THREE.Vector3(), B = new THREE.Vector3(), D = new THREE.Vector3(), O = new THREE.Vector3();
    for (let k = 0; k < n; k++) {
      const isLeader = !!o.leader && k === 0;     // continues the parent's axis (no cut-off stump at forks)
      const t = isLeader ? 1 : n === 1 && o.t0 === o.t1 ? o.t0 : o.t0 + (o.t1 - o.t0) * ((k + 0.5 + (this.r() - 0.5) * (o.jit ?? 0.8)) / n);
      parent.at(t, P); parent.tan(t, T);
      phi += (o.rot ?? 137.5) * DEG + (this.r() - 0.5) * (o.rotJit ?? 40) * DEG;
      basis(T, N, B);
      const ang = isLeader ? this.r.range(4, o.leaderAng ?? 18) * DEG : this.r.range(o.ang[0], o.ang[1]) * DEG * (o.angT ? o.angT(t) : 1);
      D.copy(T).multiplyScalar(Math.cos(ang)).addScaledVector(N, Math.sin(ang) * Math.cos(phi)).addScaledVector(B, Math.sin(ang) * Math.sin(phi));
      if (o.up && !isLeader) D.y += o.up;
      if (o.out && !isLeader) { // away from the tree's own axis (trunk base), not the (possibly offset) crown centre
        O.set(P.x - this.base.x, 0, P.z - this.base.z);
        if (O.lengthSq() < 1e-4) O.set(D.x, 0, D.z);
        if (O.lengthSq() > 1e-8) { O.normalize(); D.addScaledVector(O, o.out); }
      }
      if (o.leanBias) D.addScaledVector(this.leanDir, o.leanBias * this.leanAmt);
      if (o.flatDir) D.y *= 1 - o.flatDir;
      D.normalize();
      if (o.inward !== undefined && !isLeader) {
        this.outward(P, O);
        const hl = Math.hypot(D.x, D.z);
        if (hl > 0.2 && (D.x * O.x + D.z * O.z) / hl < o.inward && this.r() < 0.8) continue;
      }
      if (o.filter && !o.filter(P, D)) continue;
      let len;
      if (o.lenMode === 'env') {
        let Le = this.rayEnv(P, D);
        if (Le <= 0.25 && this.env) { // aimed outside the crown: bend it back toward the crown centre
          O.subVectors(this.env.c, P).normalize(); D.addScaledVector(O, 0.9).normalize(); Le = this.rayEnv(P, D);
        }
        len = Le * this.r.range(o.len[0], o.len[1]);
      }
      else if (o.lenMode === 'rel') len = L * (1 - t) * this.r.range(o.len[0], o.len[1]);
      else len = this.r.range(o.len[0], o.len[1]);
      if (o.shape) len *= o.shape(t);
      if (o.minLen && len < o.minLen) { if (o.skipShort) continue; len = o.minLen; }
      if (o.maxLen) len = Math.min(len, o.maxLen);
      const pr = parent.radAt(t);
      let r0 = Math.min(pr * (o.rMax ?? 0.8), Math.max(o.rMin ?? 0.0025, pr * (o.r ?? 0.6) * Math.pow(Math.min(1, len / Math.max(L, 0.01)), o.rPow ?? 0.35)));
      if (o.rAbs) r0 = Math.min(r0, o.rAbs * (0.8 + 0.4 * this.r()));   // r5: absolute cap (annual shoots are 4-8 mm thick at any parent size)
      if (isLeader) r0 = pr * (o.leaderR ?? 0.95);
      const child = this.grow({
        start: P.clone(), dir: D.clone(), len, r0, r1: o.r1 ?? Math.max(0.0015, r0 * 0.22), lvl: parent.lvl + 1, parent,
        pl0: parent.pl0 + t * L, seg: o.seg, trop: o.trop, tropRamp: o.tropRamp, gnarl: o.gnarl, gnarlF: o.gnarlF, flat: o.flat,
        steer: o.steer, stopOut: o.stopOut, floor: o.floor, taper: o.taper, lean: o.lean, attract: o.attract,
      });
      if (child.pruned && child.len < Math.max(0.45, child.rad[0] * 8)) { this.stems.pop(); continue; }   // pruned at birth: no stub
      child.tParent = t;
      if (isLeader) { child.isLeader = true; parent.hasLeader = true; }
      if (o.noRender) child.noRender = true;
      if (o.onChild) o.onChild(child, t);
      if (!child.clump) child.clump = parent.clump;
      out.push(child);
      if (o.next) {
        const nx = typeof o.next === 'function' ? o.next(child) : o.next;
        if (nx) this.branch(child, nx);
      }
    }
    return out;
  }

  // ------------------------------------------------------------------ leaves
  /**
   * Leaf cards along a stem. o: { t0, t1, spacing, prob, size:[a,b], aspect, cells:[], mode 'spray'|'flat'|'hang'|'up',
   *  ang:[deg], fold, terminal, tint(r)->[r,g,b], ao (override), hScale }
   */
  sprays(stem, o) {
    if (!this._spr) this._spr = new Map();
    if (stem && !this._spr.has(stem.lvl)) this._spr.set(stem.lvl, o);   // fix2: first leaf options per level (clotheBareTails)
    const L = stem.len;
    const span = (o.t1 - o.t0) * L;
    const n = Math.floor(span / o.spacing + this.r());
    const P = new THREE.Vector3(), T = new THREE.Vector3(), N = new THREE.Vector3(), B = new THREE.Vector3(), A = new THREE.Vector3();
    let phi = this.r() * Math.PI * 2;
    const add = (t, terminal) => {
      stem.at(t, P); stem.tan(t, T);
      if (terminal) A.copy(T);
      else {
        basis(T, N, B);
        phi += (o.rot ?? 137.5) * DEG + (this.r() - 0.5) * 0.6;
        const a = this.r.range(o.ang[0], o.ang[1]) * DEG;
        A.copy(T).multiplyScalar(Math.cos(a)).addScaledVector(N, Math.sin(a) * Math.cos(phi)).addScaledVector(B, Math.sin(a) * Math.sin(phi));
      }
      if (o.axisUp) A.y += o.axisUp;
      if (o.axisDown) A.y -= o.axisDown;
      A.x += (this.r() - 0.5) * 0.3; A.z += (this.r() - 0.5) * 0.3; A.normalize();
      this.addLeaf(P, A, o, stem, t);
    };
    for (let k = 0; k < n; k++) {
      if (this.r() > (o.prob ?? 1)) continue;
      add(o.t0 + (o.t1 - o.t0) * ((k + 0.5 + (this.r() - 0.5) * 0.7) / Math.max(1, n)), false);
    }
    if (o.terminal && this.r() < (o.terminal === true ? 1 : o.terminal)) add(0.985, true);
  }

  addLeaf(P, axis, o, stem, t) {
    const r = this.r;
    if (this.blockFn && this.blocked(P.x, P.y + axis.y * 0.2, P.z)) return;
    const h = r.range(o.size[0], o.size[1]);
    const cells = o.cells;
    const cell = cells[Math.floor(r() * cells.length)];
    // normal hint
    const nh = new THREE.Vector3();
    const mode = o.mode || 'spray';
    if (o.nh) nh.copy(o.nh);
    else if (mode === 'flat') { const tl = o.tilt ?? 0.6; nh.set((r() - 0.5) * tl, 1, (r() - 0.5) * tl); }
    else if (mode === 'hang') nh.set(r() - 0.5, 0, r() - 0.5);
    else if (mode === 'up') nh.set((r() - 0.5) * 0.4, 1, (r() - 0.5) * 0.4);
    else { this.outward(P, nh).multiplyScalar(0.8); nh.y += 0.65; nh.x += (r() - 0.5) * 0.9; nh.y += (r() - 0.5) * 0.6; nh.z += (r() - 0.5) * 0.9; }
    nh.normalize();
    const b = new THREE.Vector3().crossVectors(nh, axis);
    if (b.lengthSq() < 1e-6) b.set(1, 0, 0).cross(axis);
    b.normalize();
    const n = new THREE.Vector3().crossVectors(axis, b).normalize();
    this.leaves.push({
      p: P.clone(), ax: axis.clone(), b, n, h, w: h * (o.aspect ?? 1), cell,
      cup: (o.cup ?? 0.1) * (r() * 1.6 - 0.6), twist: (r() - 0.5) * (o.twist ?? 0.6), droop: o.droop ?? 0.08, flip: r() < 0.5, tint: o.tint ? (typeof o.tint === 'function' ? o.tint(r, P, stem) : o.tint) : null,
      stem, t, pad: o.pad || null, ao: o.ao ?? null, wind: o.wind ?? null, bend: o.bend ?? null, clump: o.clump || stem?.clump || null,
    });
  }

  // ------------------------------------------------------------------ queries used by mesh build
  windAt(stem, s) {
    const pl = stem.pl0 + s;
    return Math.min(1.35, Math.pow(Math.max(0, (pl - this.windStart) / this.windRange), 1.35));
  }
  /** crown-bent normal for a leaf record */
  leafNormal(lf, out) {
    if (lf.pad) {
      const pd = lf.pad; const v = out.subVectors(lf.p, pd.c);
      const lx = v.dot(pd.ax), lz = v.dot(pd.az), ly = v.y;
      out.copy(pd.ax).multiplyScalar(lx / (pd.rx * pd.rx)).addScaledVector(pd.az, lz / (pd.rz * pd.rz));
      out.y += ly / (pd.ry * pd.ry);
      return out.normalize();
    }
    if (this.customNormal) return this.customNormal(lf, out);
    if (!this.env) return out.copy(lf.n);
    this.envNormal(lf.p, out);
    if (lf.clump) { _a.subVectors(lf.p, lf.clump).normalize(); out.multiplyScalar(0.6).addScaledVector(_a, 0.4).normalize(); }
    return out;
  }
  /** foliage ambient occlusion 0..1 */
  leafAO(lf) {
    if (lf.ao !== null && lf.ao !== undefined) return lf.ao;
    if (lf.pad) {
      const pd = lf.pad; const ny = this.leafNormal(lf, _c).y;
      return clamp((0.46 + 0.54 * smoothstep(-0.75, 0.8, ny)) * pd.aoMul, 0.36, 1);
    }
    if (!this.env) return 0.8;
    const e = this.envVal(lf.p);
    const q = this.envQ(lf.p, _c);
    let ao = 0.3 + 0.7 * smoothstep(0.25, 1.0, e);
    ao *= 0.68 + 0.32 * smoothstep(-0.9, 0.7, q.y);
    return clamp(ao, 0.12, 1);
  }
  barkAO(p) {
    if (!this.env) return 1;
    const e = this.envVal(p); const q = this.envQ(p, _c);
    if (e > 1.1) return 1;
    return clamp((0.45 + 0.55 * smoothstep(0.2, 1.1, e)) * (0.75 + 0.25 * smoothstep(-1, 0.6, q.y)), 0.3, 1);
  }
}
