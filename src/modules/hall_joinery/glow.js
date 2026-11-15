// Lamp light transmitted through window paper and 纱槅 silk, baked per vertex once the rooms are furnished.
// For every vertex of a paper / gauze mesh: irradiance on its BACK face from every interior lamp, with soft
// visibility (a few jittered rays per lamp against a BVH of everything inside the hall: furniture, columns,
// beams, partitions, the leaf's own frame), plus a per-room bounce term. The result goes into glow.x
// (night, lamps) — its distribution gives bright paper near the lamps, ~40% at sills and corners, and faint
// shadow silhouettes of furniture, columns and inner lattices. glow.y (day) gets the room's daylight level.
import * as THREE from 'three';
import { MeshBVH } from 'three-mesh-bvh';

const _v = new THREE.Vector3(), _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3();
const _m = new THREE.Matrix4(), _mi = new THREE.Matrix4(), _d = new THREE.Vector3();
const Y_MAX = 3.75;   // rays run between paper (y < 3.6) and lamps (y < 3.2): nothing above can occlude

/** room behind a hall-local point (partitions at x = ±2.25, 屏门 / rear passage at z = −2.8) */
export const roomOf = (x, z) => (x > 2.25 ? 'S' : x < -2.25 ? 'B' : z < -2.8 ? 'P' : 'H');

/**
 * targets: [{ mesh, kind: 'paper'|'gauze', gain }] — meshes are children of root with identity local
 * transforms; geometry has position, normal and glow (vec2, pre-filled with an edge factor in x).
 * Generator (time-sliced by the caller): yields every few hundred vertices; returns timing / stats.
 */
export function* bakeGlow(ctx, root, targets, opt = {}) {
  const t0 = performance.now();
  const O = root.getWorldPosition(new THREE.Vector3());
  const box = new THREE.Box3(new THREE.Vector3(-5.95, -0.05, -4.5), new THREE.Vector3(5.95, 4.9, 2.95));   // hall-local interior
  // ------------------------------------------------------------------ lamps inside the hall
  const lamps = [];
  for (const r of ctx.lights.lamps || []) {
    const p = new THREE.Vector3(); r.light.getWorldPosition(p); p.sub(O);
    if (!(box.containsPoint(p) && p.z < 2.7)) continue;
    const I = Math.max(0.05, r.base || 1);
    // r5 art#12: one lamp record can stand for a PAIR of lanterns (interior_hall's 宫灯: one shadowed light between the two,
    // housing = both silk shells): bake from the real shells so the paper falls off away from each lantern
    const srcs = [p];
    if (r.housing?.length) {
      const hb = new THREE.Box3();
      for (const h of r.housing) if (h) hb.expandByObject(h);
      if (!hb.isEmpty()) {
        hb.translate(_v.copy(O).negate());
        const sz = hb.getSize(new THREE.Vector3()), c = hb.getCenter(new THREE.Vector3()), rad = r.sourceRadius || 0.2;
        if (Math.max(sz.x, sz.z) > 0.6) {
          const ax = sz.x >= sz.z ? 'x' : 'z', off = Math.max(0, sz[ax] / 2 - rad);
          srcs.length = 0;
          for (const sg of [-1, 1]) { const q = new THREE.Vector3(c.x, p.y, c.z); q[ax] += sg * off; srcs.push(q); }
        }
      }
    }
    for (const q of srcs) lamps.push({ p: q, I: I / srcs.length, room: roomOf(q.x, q.z) });
  }
  if (!lamps.length) lamps.push(...(opt.fallback || []).map((l) => ({ p: new THREE.Vector3(...l.p), I: l.I, room: roomOf(l.p[0], l.p[2]) })));
  // ------------------------------------------------------------------ occluders (hall-local triangles)
  const skip = new Set(targets.map((t) => t.mesh));
  for (const m of opt.skip || []) if (m) skip.add(m);
  const wbox = box.clone().translate(O);
  const pos = [];
  let nMesh = 0;
  const nearLamp = (x, y, z) => { for (const l of lamps) { const dx = x - l.p.x, dy = y - l.p.y, dz = z - l.p.z; if (dx * dx + dy * dy + dz * dz < 0.1) return true; } return false; };
  const addGeo = (g, M) => {
    const P = g.attributes.position; if (!P) return;
    const idx = g.index;
    const n = idx ? idx.count : P.count;
    for (let i = 0; i < n; i += 3) {
      const ia = idx ? idx.getX(i) : i, ib = idx ? idx.getX(i + 1) : i + 1, ic = idx ? idx.getX(i + 2) : i + 2;
      _a.fromBufferAttribute(P, ia).applyMatrix4(M); _b.fromBufferAttribute(P, ib).applyMatrix4(M); _c.fromBufferAttribute(P, ic).applyMatrix4(M);
      const minx = Math.min(_a.x, _b.x, _c.x), maxx = Math.max(_a.x, _b.x, _c.x);
      if (maxx < box.min.x || minx > box.max.x) continue;
      const minz = Math.min(_a.z, _b.z, _c.z), maxz = Math.max(_a.z, _b.z, _c.z);
      if (maxz < box.min.z || minz > box.max.z) continue;
      const miny = Math.min(_a.y, _b.y, _c.y), maxy = Math.max(_a.y, _b.y, _c.y);
      if (maxy < box.min.y || miny > Y_MAX) continue;
      _v.subVectors(_b, _a); _d.subVectors(_c, _a); _v.cross(_d);
      if (_v.lengthSq() < 4e-8) continue;                   // < ~1 cm²: irrelevant for 4 cm soft shadows
      if (nearLamp((_a.x + _b.x + _c.x) / 3, (_a.y + _b.y + _c.y) / 3, (_a.z + _b.z + _c.z) / 3)) continue;
      pos.push(_a.x, _a.y, _a.z, _b.x, _b.y, _b.z, _c.x, _c.y, _c.z);
    }
  };
  const toLocal = new THREE.Matrix4().makeTranslation(-O.x, -O.y, -O.z);
  ctx.scene.updateMatrixWorld(true);
  // r5: collect the candidate meshes first, then convert them in ~25 ms slices (the r3 single pass was a 350 ms stall)
  const cand = [];
  ctx.scene.traverseVisible((o) => cand.push(o));
  let tSl = performance.now();
  for (const o of cand) {
    if (performance.now() - tSl > 25) { yield 0; tSl = performance.now(); }
    collect(o);
  }
  function collect(o) {
    if (!o.isMesh || skip.has(o) || !o.geometry?.attributes?.position) return;
    const mat = Array.isArray(o.material) ? o.material[0] : o.material;
    if (!mat || mat.transparent || mat.alphaTest > 0.3 || mat.visible === false) return;
    if (o.userData.foliage || o.userData.noCastShadow || o.userData.noShadow) return;   // non-casters do not occlude
    if (mat.emissive && mat.emissive.r + mat.emissive.g + mat.emissive.b > 0.03 && mat.emissiveIntensity > 0) return; // silk, flames, paper
    if (mat.emissive && mat.emissive.r + mat.emissive.g + mat.emissive.b > 0.03 && (mat.emissiveMap || /silk|flame|paper|lantern|glow/i.test(mat.name + o.name))) return;
    const g = o.geometry;
    if (!g.boundingBox) g.computeBoundingBox();
    if (o.isInstancedMesh) {
      for (let i = 0; i < o.count; i++) {
        o.getMatrixAt(i, _mi);
        _m.multiplyMatrices(o.matrixWorld, _mi);
        _v.setFromMatrixPosition(_m);
        if (!wbox.containsPoint(_v) && wbox.distanceToPoint(_v) > 1.5) continue;
        addGeo(g, _m.premultiply(toLocal));
      }
      nMesh++;
      return;
    }
    const bb = g.boundingBox.clone().applyMatrix4(o.matrixWorld);
    if (!bb.intersectsBox(wbox)) return;
    addGeo(g, _m.multiplyMatrices(toLocal, o.matrixWorld));
    nMesh++;
  }
  const t1 = performance.now();
  yield 0;
  // r5: several BVHs over x-bands of the hall (each build ~100-150 ms, one per frame) instead of one 1.1 s build
  const NB = 8, nTri = pos.length / 9;
  const cxs = new Float32Array(nTri);
  for (let i = 0; i < nTri; i++) cxs[i] = (pos[i * 9] + pos[i * 9 + 3] + pos[i * 9 + 6]) / 3;
  const sorted = Float32Array.from(cxs).sort();
  const cuts = []; for (let k = 1; k < NB; k++) cuts.push(sorted[Math.floor(nTri * k / NB)] ?? 0);
  const band = (x) => { let k = 0; while (k < cuts.length && x >= cuts[k]) k++; return k; };
  const parts = Array.from({ length: NB }, () => []);
  for (let i = 0; i < nTri; i++) { const P = parts[band(cxs[i])]; for (let j = 0; j < 9; j++) P.push(pos[i * 9 + j]); }
  yield 0;
  const bvhs = [];
  for (const P of parts) {
    if (!P.length) continue;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
    bvhs.push({ g, bvh: new MeshBVH(g) });
    yield 0;
  }
  // visibility: any hit in any band
  const bvh = { raycastFirst(ray, side, near, far) { for (const b of bvhs) { const h = b.bvh.raycastFirst(ray, side, near, far); if (h) return h; } return null; } };
  const t2 = performance.now();
  // ------------------------------------------------------------------ r3: floor dust under / around furniture
  const dustStats = opt.floors?.length ? yield* floorDust(bvh, opt.floors) : null;
  // ------------------------------------------------------------------ per-room bounce (lamp power / floor area)
  const AREA = { H: 22.7, S: 23.0, B: 23.0, P: 5.6 };
  const bounce = { H: 0, S: 0, B: 0, P: 0 };
  for (const l of lamps) bounce[l.room] += l.I / AREA[l.room];
  // light that leaks between rooms (open 罩, gauze, open leaves) adds a little to the neighbours
  const leak = { H: 0.35 * (bounce.S + bounce.B) + 0.2 * bounce.P, S: 0.3 * bounce.H, B: 0.22 * bounce.H, P: 0.15 * bounce.H + 0.1 * bounce.S };
  const DAY = opt.dayLevel || { H: 1.0, S: 0.9, B: 0.75, P: 0.55 };
  // ------------------------------------------------------------------ rays
  const ray = new THREE.Ray();
  const JIT = [[0, 0, 0], [0.09, 0.05, 0.02], [-0.07, -0.04, 0.07], [0.02, -0.06, -0.09], [-0.04, 0.08, -0.05]];
  let nRays = 0;
  const p = new THREE.Vector3(), n = new THREE.Vector3(), q = new THREE.Vector3(), d = new THREE.Vector3();
  const stats = {};
  for (const T of targets) {
    const g = T.mesh.geometry;
    const P = g.attributes.position, N = g.attributes.normal, G = g.attributes.glow;
    // keep a plausible provisional glow (edge factor x 0.55) until this sheet's bake completes
    const edgeK = new Float32Array(P.count);
    for (let i = 0; i < P.count; i++) { edgeK[i] = G.getX(i); G.setXY(i, edgeK[i] * 0.55, T.kind === 'gauze' ? edgeK[i] * 0.8 : 0); }
    G.needsUpdate = true;
    const cache = new Map();
    let mx = 0, work = 0;
    const raw = new Float32Array(P.count), rooms = new Array(P.count);
    for (let i = 0; i < P.count; i++) {
      p.fromBufferAttribute(P, i); n.fromBufferAttribute(N, i);
      const key = `${Math.round(p.x * 500)},${Math.round(p.y * 500)},${Math.round(p.z * 500)},${n.x > 0.5 ? 1 : n.x < -0.5 ? 2 : n.z > 0.5 ? 3 : 4}`;
      let E = cache.get(key);
      if (E === undefined) {
        q.copy(p).addScaledVector(n, -0.3);
        const rm = roomOf(q.x, q.z);
        let e = 0;
        for (const l of lamps) {
          d.subVectors(l.p, p);
          const dist2 = d.lengthSq(), dist = Math.sqrt(dist2);
          const cosB = -d.dot(n) / dist;                  // lamp must be behind the sheet
          if (cosB <= 0.02) continue;
          const unocc = l.I * (0.25 + 0.75 * cosB) / (dist2 + 0.3);
          if (unocc < 0.006) continue;
          // soft shadows (jittered rays) only where it shows: same-room, non-faint lamps; other rooms are mostly blocked
          const samples = l.room !== rm || unocc < 0.03 ? 1 : (T.samples ?? (T.kind === 'gauze' ? 2 : 3));
          let vis = 0;
          ray.origin.copy(p).addScaledVector(n, -0.0045);
          for (let s = 0; s < samples; s++) {
            const J = JIT[s];
            ray.direction.set(l.p.x + J[0] - ray.origin.x, l.p.y + J[1] - ray.origin.y, l.p.z + J[2] - ray.origin.z);
            const far = ray.direction.length() - 0.06;
            ray.direction.normalize();
            const hit = bvh.raycastFirst(ray, THREE.DoubleSide, 0, far);
            nRays++; work++;
            if (!hit) vis++;
          }
          e += unocc * (vis / samples);
          if (T.kind === 'paper') { const st = l.st || (l.st = { n: 0, vis: 0, max: 0 }); st.n++; st.vis += vis / samples; st.max = Math.max(st.max, unocc); }
        }
        // bounce light from walls / floor / ceiling of the room behind (less near the floor)
        const hk = 0.55 + 0.45 * Math.min(1, Math.max(0, (p.y - 0.2) / 1.6));
        e += (T.bounce ?? 0.42) * (bounce[rm] + leak[rm]) * hk;
        E = [e, rm];
        cache.set(key, E);
        if (work > 1500) { work = 0; yield 1; }
      }
      raw[i] = E[0]; rooms[i] = E[1];
    }
    for (let i = 0; i < P.count; i++) {
      const rmc = rooms[i], E = raw[i];
      // r3: strong compression E / (E + half) (every pane ~ the same). r5 art#12 (T.knee): nearly linear in the transmitted
      // irradiance with a soft knee, so panes far from a lamp fall off by 1-2 EV and shadows of columns / furniture print
      const half = T.half ?? 0.42;
      // (T.gamma > 1: a little extra contrast so the pattern of the lamps reads against the porch lanterns' light on the
      // outer face, which is the same everywhere along the front)
      const f = T.knee ? (T.gain ?? 1.2) * Math.pow(E, T.gamma ?? 1) / (1 + E / T.knee) : (T.gain ?? 1.4) * E / (E + half);
      const edge = edgeK[i];
      G.setXY(i, edge * f, T.kind === 'gauze' ? edge * (DAY[rmc] ?? 0.8) : 0);
      mx = Math.max(mx, edge * f);
    }
    G.needsUpdate = true;
    const gx = Float32Array.from({ length: P.count }, (_, i) => G.getX(i)).sort();
    const pc = (q) => +gx[Math.min(gx.length - 1, Math.floor(gx.length * q))].toFixed(3);
    stats[T.kind + '_' + T.mesh.name] = { verts: P.count, unique: cache.size, max: +mx.toFixed(2), p10: pc(0.1), p50: pc(0.5), p90: pc(0.9) };
  }
  for (const b of bvhs) b.g.dispose();
  const t3 = performance.now();
  return { lamps: lamps.length, lampList: lamps.map((l) => [+l.p.x.toFixed(2), +l.p.y.toFixed(2), +l.p.z.toFixed(2), +l.I.toFixed(2), l.room, l.st ? l.st.n : 0, l.st ? +(l.st.vis / Math.max(1, l.st.n)).toFixed(2) : 0, l.st ? +l.st.max.toFixed(2) : 0]), occluderTris: pos.length / 9, meshes: nMesh, rays: nRays, msCollect: Math.round(t1 - t0), msBVH: Math.round(t2 - t1), msRays: Math.round(t3 - t2), stats, dust: dustStats };
}

/**
 * r3: dust and grime on the floors where brooms do not reach — under tables, chairs, beds and chests, and along the
 * walls / sills. Per unique floor vertex: 5 short rays (straight up + four at 40 deg) against the hall BVH; hits within
 * 0.85 m (closer = stronger) darken the vertex colour and roughen it (glow.x polish factor up).
 * floors: [{ mesh, dark (max darkening), rough (max roughness gain) }]
 */
function* floorDust(bvh, floors) {
  const ray = new THREE.Ray();
  const s40 = Math.sin(40 * Math.PI / 180), c40 = Math.cos(40 * Math.PI / 180);
  const DIRS = [[0, 1, 0], [s40, c40, 0], [-s40, c40, 0], [0, c40, s40], [0, c40, -s40]];
  const MAXD = 0.85;
  const p = new THREE.Vector3();
  let work = 0, rays = 0, verts = 0, dusty = 0;
  for (const F of floors) {
    const g = F.mesh.geometry, P = g.attributes.position, C = g.attributes.color, G = g.attributes.hjPol || g.attributes.glow, N = g.attributes.normal;
    if (!P || !C) continue;
    const cache = new Map();
    for (let i = 0; i < P.count; i++) {
      if (N && N.getY(i) < 0.5) continue;                 // tops and arris strips only (not the mortar bed sides)
      p.fromBufferAttribute(P, i);
      const key = `${Math.round(p.x * 200)},${Math.round(p.z * 200)}`;
      let d = cache.get(key);
      if (d === undefined) {
        let acc = 0;
        for (const D of DIRS) {
          ray.origin.set(p.x, p.y + 0.004, p.z);
          ray.direction.set(D[0], D[1], D[2]);
          const hit = bvh.raycastFirst(ray, THREE.DoubleSide, 0, MAXD);
          rays++; work++;
          if (hit) acc += Math.pow(1 - hit.distance / MAXD, 0.6);
        }
        d = Math.min(1, acc / DIRS.length * 1.35);
        cache.set(key, d);
        if (work > 2500) { work = 0; yield 1; }
      }
      if (d > 0.01) {
        const k = 1 - F.dark * d;
        C.setXYZ(i, C.getX(i) * k, C.getY(i) * k, C.getZ(i) * k * 0.985);
        if (G) G.setX(i, G.getX(i) * (1 + F.rough * d));
        dusty++;
      }
      verts++;
    }
    C.needsUpdate = true; if (G) G.needsUpdate = true;
  }
  return { rays, verts, dusty };
}
