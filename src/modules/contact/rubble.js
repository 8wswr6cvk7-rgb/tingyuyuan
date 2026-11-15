// 接地 RUBBLE (r7 s3 contact, M5): what time leaves at the foot of every stone that stands in soil. DEFAULT OFF (?ctrubble).
// The contact RING of each stone is read from its own mesh (the far-LOD surface's crossing with the ground, per triangle),
// so the pieces sit exactly where the stone enters the soil. Per ring point
// (4 cm apart), with the slope side (+ = the face looks uphill) and a 0.5 m density noise:
//   chips  1-4 cm angular limestone / yellow-stone flakes, big near the stone -> small outward, fanned DOWNSLOPE (rain wash)
//   grit   0.4-1.2 cm, a wider and denser apron of the same, also fanned downslope
//   clods  1.5-4.5 cm humus lumps heaped against the UPHILL faces (soil held back by the stone), a few elsewhere
//   fillet low soil mounds (7-22 cm long, 2-9 cm high) half-buried against the stone face every ~10 cm: the ground visibly
//          rises to meet the stone (backfill, heaped higher on the uphill faces), so the stone / ground line becomes a soft
//          concave fillet in silhouette (rendered as contact soil = the ground's own colour on ?ctrock pages)
// Everything is instanced and rendered with the shared rock program (chips / grit kind 6 = instance colour; clods kind 10 =
// humus with crumbs, tinted toward the real ground colour on ?ctrock pages): it reaches the path tracer as geometry.
// In-page: window.__contact.set({ rubble: 0 | 1 }) toggles the group's visibility (the tracer skips invisible meshes).
import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { rng, noise } from '../../core/util.js';
import { MeshBVH } from 'three-mesh-bvh';
import { POCKET_ON, PQ, pocketMap, rootGeometry, pathDistFn, thinK, capByDistance, POCKET_BUDGET } from './pockets.js';

const PARAMS = typeof location !== 'undefined' ? new URLSearchParams(location.search) : new URLSearchParams('');
// 11-05 CLIENT DECISION ('都按建议来'): DEFAULT ON; '=0' restores the old default (all off: ?ctfield=0&ctrock=0&ctrubble=0&ctapron=0&ctpavgy=0&ctpocket=0)
export const RUBBLE_ON = PARAMS.get('ctrubble') !== '0';   // fillet domes stay OPT-IN (?ctrubble=1,1,1,1)
// ?ctrubble=<density>,<fan>,<clods>,<fillet>  (1,1,1,0; fillet 0 = none). v11: fillets OPT-IN (?ctrubble=1,1,1,1) - c4 hill /
// c_hillRockZ: the overlapping domes render as one smooth, single-tone, faceted collar behind the stone = a new shell; the
// ground-side heap (field + ground.js) and the stone's soil skin carry the transition instead
const Q = (() => { const a = (PARAMS.get('ctrubble') || '').split(',').map(Number); return [1, 1, 1, 0].map((d, i) => (Number.isFinite(a[i]) && a[i] >= 0 && (i === 3 || a[i] > 0) ? a[i] : d)); })();

/** a low dome with a skirt that dips below its base (the edge always ends under the ground): 41 vertices, smooth */
export function moundGeometry() {
  const seg = 10, prof = [[0.42, 0.97], [0.75, 0.7], [0.97, 0.28], [1.12, -0.45]];
  const pos = [0, 1, 0], idx = [];
  for (const [r, y] of prof) for (let i = 0; i < seg; i++) { const a = (i / seg) * Math.PI * 2; pos.push(Math.cos(a) * r, y, Math.sin(a) * r); }
  for (let i = 0; i < seg; i++) idx.push(0, 1 + ((i + 1) % seg), 1 + i);
  for (let j = 0; j < prof.length - 1; j++) for (let i = 0; i < seg; i++) {
    const a = 1 + j * seg + i, b = 1 + j * seg + ((i + 1) % seg), c = a + seg, d = b + seg;
    idx.push(a, b, c, b, d, c);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals();
  const n = pos.length / 3, rk = new Float32Array(n * 4), uv = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) { rk[i * 4] = 0.85; rk[i * 4 + 1] = 0.2; rk[i * 4 + 2] = 10.5; rk[i * 4 + 3] = 0; }
  g.setAttribute('aRock', new THREE.BufferAttribute(rk, 4)); g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return g;
}

/**
 * Contact ring of a mesh = where its surface crosses the ground: per triangle, the segment between its two edge crossings
 * of the zero level of (y - ground), sampled every `cell` m and hashed to one point per cell. Works for dense rock meshes and
 * for low-poly slabs alike (no vertex needs to lie on the ground). [{ x, y, z, nx, nz }] (world, n = outward face normal xz)
 */
export function ringOf(geo, matrix, groundAt, coarseAt, cell, out, seen, waterY) {   // also contact/g9geo.js (?ctgeo)
  const P = geo.attributes.position.array, n = P.length / 3;
  const W = new Float32Array(n * 3), Hg = new Float32Array(n);
  const v = new THREE.Vector3();
  for (let i = 0; i < n; i++) {
    v.set(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]); if (matrix) v.applyMatrix4(matrix);
    W[i * 3] = v.x; W[i * 3 + 1] = v.y; W[i * 3 + 2] = v.z;
    let h = 1e3;
    const c = coarseAt ? coarseAt(v.x, v.z) : null;
    if (c === null || Math.abs(v.y - c) < 0.6) h = v.y - groundAt(v.x, v.z);
    Hg[i] = h;
  }
  const I = geo.index ? geo.index.array : null, nt = I ? I.length / 3 : n / 3;
  const e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), fn = new THREE.Vector3();
  const cr = [];
  for (let t = 0; t < nt; t++) {
    const a = I ? I[t * 3] : t * 3, b = I ? I[t * 3 + 1] : t * 3 + 1, c = I ? I[t * 3 + 2] : t * 3 + 2;
    const ha = Hg[a], hb = Hg[b], hc = Hg[c];
    if (ha > 900 || hb > 900 || hc > 900) continue;
    const pos = (ha > 0) + (hb > 0) + (hc > 0);
    if (pos === 0 || pos === 3) continue;
    cr.length = 0;
    for (const [p, q, hp, hq] of [[a, b, ha, hb], [b, c, hb, hc], [c, a, hc, ha]]) {
      if ((hp > 0) === (hq > 0)) continue;
      const f = hp / (hp - hq);
      cr.push([W[p * 3] + (W[q * 3] - W[p * 3]) * f, W[p * 3 + 1] + (W[q * 3 + 1] - W[p * 3 + 1]) * f, W[p * 3 + 2] + (W[q * 3 + 2] - W[p * 3 + 2]) * f]);
    }
    if (cr.length < 2) continue;
    e1.set(W[b * 3] - W[a * 3], W[b * 3 + 1] - W[a * 3 + 1], W[b * 3 + 2] - W[a * 3 + 2]);
    e2.set(W[c * 3] - W[a * 3], W[c * 3 + 1] - W[a * 3 + 1], W[c * 3 + 2] - W[a * 3 + 2]);
    fn.crossVectors(e1, e2);
    if (matrix && matrix.determinant() < 0) fn.negate();
    const fl = fn.length(); if (fl < 1e-12) continue;
    fn.divideScalar(fl);
    if (Math.abs(fn.y) > 0.85) continue;          // a flat underside / top grazing the ground is not a wall foot
    const l = Math.hypot(fn.x, fn.z) || 1, nx = fn.x / l, nz = fn.z / l;
    const [p0, p1] = cr, len = Math.hypot(p1[0] - p0[0], p1[2] - p0[2]);
    const steps = Math.max(1, Math.ceil(len / (cell * 0.7)));
    for (let k = 0; k <= steps; k++) {
      const u = k / steps, x = p0[0] + (p1[0] - p0[0]) * u, y = p0[1] + (p1[1] - p0[1]) * u, z = p0[2] + (p1[2] - p0[2]) * u;
      if (y < waterY + 0.04) continue;
      const key = Math.floor(x / cell) * 100003 + Math.floor(z / cell);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ x, y, z, nx, nz });
    }
  }
}

function chipGeometry(seed, detail, flatK, kind, tetra = false) {
  const r = rng(seed);
  let g = tetra === 'octa' ? new THREE.OctahedronGeometry(1, 0) : tetra ? new THREE.TetrahedronGeometry(1, 0) : new THREE.IcosahedronGeometry(1, detail);   // p1c: 'octa' = 24-vert pocket chips   // grit: 12-vert grains (PT vertex diet)   // non-indexed: flat facets = fresh fracture planes
  const p = g.attributes.position;
  // one jitter per distinct corner (keyed by its rounded position) so the facets stay closed
  const J = new Map();
  for (let i = 0; i < p.count; i++) {
    const k = `${p.getX(i).toFixed(3)},${p.getY(i).toFixed(3)},${p.getZ(i).toFixed(3)}`;
    if (!J.has(k)) J.set(k, 0.62 + 0.55 * r());
    const f = J.get(k);
    p.setXYZ(i, p.getX(i) * f, p.getY(i) * f * flatK, p.getZ(i) * f);
  }
  g.computeVertexNormals();
  const rk = new Float32Array(p.count * 4);
  for (let i = 0; i < p.count; i++) { rk[i * 4] = 0.55 + 0.45 * Math.min(1, (p.getY(i) / flatK + 1) / 1.6); rk[i * 4 + 1] = 0.62; rk[i * 4 + 2] = kind; rk[i * 4 + 3] = 0; }
  g.setAttribute('aRock', new THREE.BufferAttribute(rk, 4));
  const uv = new Float32Array(p.count * 2); for (let i = 0; i < p.count; i++) { uv[i * 2] = p.getX(i) * 0.05; uv[i * 2 + 1] = p.getZ(i) * 0.05; }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return g;
}

/**
 * items: [{ geo, matrix | null, kind: 'taihu' | 'yellow' }] (the stones that stand in soil), mats: rockery materials.
 * Returns the group (added to root) and stats.
 */
export async function buildRubble(ctx, root, items, mats, opts = {}) {
  const { layout } = ctx;
  const heightAt = ctx.registry.terrain?.heightAt || layout.groundHeight;
  const groundAt = opts.groundAt || heightAt;
  const yieldNow = opts.yield || (() => Promise.resolve());
  const t0 = performance.now();
  const ring = [], seen = new Set();
  let tk = performance.now();
  for (let si = 0; si < items.length; si++) {
    const it = items[si];
    const n0 = ring.length;
    ringOf(it.geo, it.matrix, groundAt, opts.coarseAt || null, 0.04, ring, seen, layout.WATER_Y);
    for (let i = n0; i < ring.length; i++) { ring[i].yellow = it.kind === 'yellow'; ring[i].granite = it.kind === 'granite'; ring[i].sid = si; }
    if (performance.now() - tk > 60) { await yieldNow(); tk = performance.now(); }
  }
  // built surfaces at ground level (stair treads): a piece whose spot is covered by one would lie ON the next tread or against
  // its riser (c2: pale chips on the hill steps) -> skipped. One BVH per built item, world space, positions only.
  const cover = [];
  for (const it of items) {
    if (it.kind !== 'granite') continue;
    const g = new THREE.BufferGeometry(); g.setAttribute('position', it.geo.attributes.position.clone());
    if (it.geo.index) g.setIndex(it.geo.index.clone());
    if (it.matrix) g.applyMatrix4(it.matrix);
    cover.push(new MeshBVH(g));
  }
  const ray = new THREE.Ray(new THREE.Vector3(), new THREE.Vector3(0, -1, 0));
  let nCovered = 0;
  const covered = (x, z) => {
    if (!cover.length) return false;
    const g = heightAt(x, z); ray.origin.set(x, g + 2, z);
    for (const b of cover) { const h = b.raycastFirst(ray, THREE.DoubleSide, 0, 4); if (h && h.point.y > g - 0.04) { nCovered++; return true; } }
    return false;
  };
  const r = rng(7311);
  const chips = [], grit = [], clods = [], fillet = [];
  // local ground slope (|grad h|) and normal: pieces lie ON the slope (a flat disc on a 40 deg bank = a shelf)
  const slopeAt = (x, z) => { const e = 0.12; const gx = (heightAt(x + e, z) - heightAt(x - e, z)) / (2 * e), gz = (heightAt(x, z + e) - heightAt(x, z - e)) / (2 * e); return [gx, gz, Math.hypot(gx, gz)]; };
  const fSeen = new Set();
  const gS = 0.18;   // ground gradient baseline (m)
  for (const P of ring) {
    // slope side of this face: + looks uphill
    const gx = (heightAt(P.x + gS, P.z) - heightAt(P.x - gS, P.z)) / (2 * gS), gz = (heightAt(P.x, P.z + gS) - heightAt(P.x, P.z - gS)) / (2 * gS);
    const sl = Math.hypot(gx, gz);
    const side = sl > 1e-3 ? (P.nx * gx + P.nz * gz) / sl * Math.min(1, Math.max(0, (sl - 0.03) / 0.27)) : 0;
    const up = Math.max(side, 0), dn = Math.max(-side, 0);
    if (sl > 1.0) continue;   // steeper than 45 deg: a bank / cliff face, nothing settles there
    const dens = Math.min(1, Math.max(0, (noise.noise2(P.x * 1.9 + 3.1, P.z * 1.9 - 7.7) * 0.5 + 0.5 - 0.28) / 0.42)) * Q[0];
    const tx = -P.nz, tz = P.nx;
    const put = (list, d, t, size) => { const x = P.x + P.nx * d + tx * t, z = P.z + P.nz * d + tz * t; if (!covered(x, z)) list.push({ x, z, size, yellow: P.yellow, granite: P.granite, d }); };
    if (r() < 0.14 * dens * (1 + 1.4 * dn * Q[1])) {
      const d = 0.008 + Math.pow(r(), 1.7) * (0.07 + 0.22 * dn * Q[1]);
      put(chips, d, (r() - 0.5) * 0.04, (0.011 + 0.03 * r()) * (1 - 0.45 * Math.min(1, d / 0.25)));
    }
    const ng = Math.floor(r() * 1.8 * dens * (1 + dn * Q[1]));
    for (let k = 0; k < ng; k++) { const d = 0.004 + Math.pow(r(), 1.3) * (0.05 + 0.24 * dn * Q[1]); put(grit, d, (r() - 0.5) * 0.05, 0.004 + 0.009 * r() * (1 - 0.4 * Math.min(1, d / 0.25))); }
    if (!P.granite && r() < (0.035 + 0.35 * up) * (0.4 + 0.6 * dens) * Q[2]) put(clods, r() * 0.045, (r() - 0.5) * 0.03, 0.014 + 0.03 * r());
    // fillet mounds, ~10 cm apart along the ring (thinned on a 9 cm hash), smaller on the washed downhill faces
    if (Q[3] > 0 && !P.granite && !(dn > 0.4 && sl > 0.6)) {   // tilted to the slope; not on steep washed downhill faces   // not on stair treads: the next tread lies at ground level (mounds poked through it)
      const key = Math.floor(P.x / 0.08) * 100003 + Math.floor(P.z / 0.08);
      if (!fSeen.has(key) && r() < 0.85) {
        fSeen.add(key);
        // flat, wide, overlapping ramps (h / w ~ .15-.25): a continuous backfill slope, not a row of domes
        // NARROW corner fillets right at the face (4-13 cm wide, 1-5 cm high): wide domes read as smooth collar plates over the
        // terrain's own texture; the broad ring is the terrain hook's job (field + ground.js)
        const w = (0.045 + 0.04 * r() + 0.045 * up) * (1 - 0.4 * dn) * Q[3], h = (0.012 + 0.012 * r() + 0.025 * up) * (1 - 0.5 * dn) * Q[3];
        if (!covered(P.x + P.nx * w * 0.5, P.z + P.nz * w * 0.5)) fillet.push({ x: P.x + P.nx * w * 0.05, z: P.z + P.nz * w * 0.05, w, h, yaw: Math.atan2(P.nx, P.nz), yellow: P.yellow });
      }
    }
  }
  await yieldNow();
  // instanced meshes
  const group = new THREE.Group(); group.name = 'contact_rubble'; root.add(group);
  ctx.tag(group, { noRainOcc: true });
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), s = new THREE.Vector3(), p = new THREE.Vector3(), col = new THREE.Color();
  const UP = new THREE.Vector3(0, 1, 0), gN = new THREE.Vector3(), qT = new THREE.Quaternion();
  const tilt = (x, z) => { const [gx, gz] = slopeAt(x, z); gN.set(-gx, 1, -gz).normalize(); return qT.setFromUnitVectors(UP, gN); };
  const mk = (geo, mat, list, name, colour, fyR, sinkR) => {
    if (!list.length) return null;
    const im = new THREE.InstancedMesh(geo, mat, list.length);
    const cc = new Float32Array(list.length * 3);   // colour per piece -> aCtCol (material.js CT_PC: reaches the PT capture)
    list.forEach((o, i) => {
      const fy = fyR[0] + (fyR[1] - fyR[0]) * r();
      const g = heightAt(o.x, o.z);
      p.set(o.x, g + o.size * fy * (sinkR[0] + (sinkR[1] - sinkR[0]) * r()), o.z);
      e.set((r() - 0.5) * 0.7, r() * Math.PI * 2, (r() - 0.5) * 0.7); q.setFromEuler(e); q.premultiply(tilt(o.x, o.z));
      s.set(o.size * (0.85 + 0.6 * r()), o.size * fy, o.size * (0.8 + 0.4 * r()));
      m4.compose(p, q, s); im.setMatrixAt(i, m4);
      colour(col, o); cc[i * 3] = col.r; cc[i * 3 + 1] = col.g; cc[i * 3 + 2] = col.b;
    });
    geo.setAttribute('aCtCol', new THREE.InstancedBufferAttribute(cc, 3));
    im.instanceMatrix.needsUpdate = true; if (im.instanceColor) im.instanceColor.needsUpdate = true;
    im.computeBoundingBox(); im.computeBoundingSphere();
    im.name = name;
    ctx.tag(im, { noCastShadow: true, noPointShadow: true, noRainOcc: true });
    im.userData.pmGroundRest = true;   // parity: re-seated on the PT displaced ground (V3)
    im.userData.pmNoJunction = true;   // parity: loose pieces never take the PT per-hit junction (mats.taihu carries pmJunction)
    group.add(im);
    return im;
  };
  // limestone flakes: the parent stone's grey, a little paler on fresh breaks, some darker (weathered / damp); yellow-stone ochre
  const stoneCol = (c, o) => {
    const t = r();
    if (o.yellow) { const v = 0.75 + 0.35 * r(); c.setRGB(0.29 * v, 0.236 * v, 0.17 * v); return; }
    if (o.granite) { const v = 0.12 + 0.08 * r(); c.setRGB(v, v * 0.99, v * 0.96); return; }   // darker than the wet treads (c2: pale chips read as litter)
    const v = t < 0.15 ? 0.09 + 0.03 * r() : 0.13 + 0.07 * r();
    c.setRGB(v * 0.98, v, v * 1.04);
  };
  const gritCol = (c, o) => { const v = 0.06 + 0.08 * r(); if (o.yellow) c.setRGB(v * 1.5, v * 1.2, v * 0.85); else c.setRGB(v * 1.02, v, v * 0.95); };
  const out = {
    chips: mk(chipGeometry(11, 0, 0.6, 6.75), mats.taihu, chips, 'contact_chips', stoneCol, [0.45, 0.8], [-0.1, 0.35]),
    grit: mk(chipGeometry(12, 0, 0.75, 6.75, true), mats.taihu, grit, 'contact_grit', gritCol, [0.6, 1.0], [-0.2, 0.3]),
    clods: mk((() => { const g = chipGeometry(13, 1, 0.55, 10.5); g.deleteAttribute('normal'); g.deleteAttribute('uv'); const m = mergeVertices(g, 1e-3); m.computeVertexNormals(); for (let i = 0; i < m.attributes.aRock.count; i++) m.attributes.aRock.setY(i, 0.2); const uv = new Float32Array(m.attributes.position.count * 2); m.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); return m; })(), mats.taihu, clods, 'contact_clods', (c) => c.setRGB(1, 1, 1), [0.45, 0.7], [-0.25, 0.1]),
  };
  if (fillet.length) {
    const im = new THREE.InstancedMesh(moundGeometry(), mats.taihu, fillet.length);
    fillet.forEach((o, i) => {
      const g = Math.min(heightAt(o.x, o.z), heightAt(o.x + Math.sin(o.yaw) * o.w * 0.6, o.z + Math.cos(o.yaw) * o.w * 0.6));
      p.set(o.x, g - o.h * 0.25, o.z);
      e.set((r() - 0.5) * 0.12, o.yaw + (r() - 0.5) * 0.3, (r() - 0.5) * 0.12, 'YXZ'); q.setFromEuler(e); q.premultiply(tilt(o.x, o.z));
      s.set(o.w * (1.15 + 0.4 * r()), o.h, o.w * (0.75 + 0.2 * r()));   // long along the stone face (local x), shorter outward (z)
      m4.compose(p, q, s); im.setMatrixAt(i, m4); im.setColorAt(i, col.setRGB(1, 1, 1));
    });
    im.instanceMatrix.needsUpdate = true; im.instanceColor.needsUpdate = true; im.computeBoundingBox(); im.computeBoundingSphere();
    im.name = 'contact_fillet'; im.userData.pmGroundRest = true; im.userData.pmNoJunction = true; ctx.tag(im, { noCastShadow: true, noPointShadow: true, noRainOcc: true });
    group.add(im); out.fillet = im;
  }
  group.visible = RUBBLE_ON;
  let verts = 0;
  for (const im of Object.values(out)) if (im) verts += im.geometry.attributes.position.count * im.count;
  const stats = { ring: ring.length, chips: chips.length, grit: grit.length, clods: clods.length, fillet: fillet.length, covered: nCovered, verts, ms: Math.round(performance.now() - t0) };
  console.log('[contact] rubble ' + JSON.stringify(stats));
  // ------------------------------------------------------------------ r7 s3 contact p1 (?ctpocket): the soil pockets between stones
  let pocketGroup = null;
  if (POCKET_ON) {
    await yieldNow();
    // p1f: a lazy BVH per natural stone (only the stones whose concave outline needs asking) for the pocket map's borderline cells
    // and for clearance checks of the pocket plants: is anything of that stone in front of this soil point along the ground normal?
    const bvhOf = new Map(), exRay = new THREE.Ray(), exN = new THREE.Vector3();
    const stoneBVH = (sid) => {
      if (sid == null || sid < 0) return null;
      let b = bvhOf.get(sid);
      if (b === undefined) {
        const it = items[sid]; b = null;
        if (it && it.kind !== 'granite') { const g = new THREE.BufferGeometry(); g.setAttribute('position', it.geo.attributes.position.clone()); if (it.geo.index) g.setIndex(it.geo.index.clone()); if (it.matrix) g.applyMatrix4(it.matrix); b = new MeshBVH(g); }
        bvhOf.set(sid, b);
      }
      return b;
    };
    const exposed = (x, z, sid, dist = 0.3) => {
      const b = stoneBVH(sid); if (!b) return true;
      const g = heightAt(x, z), e = 0.05;
      exN.set(-(heightAt(x + e, z) - heightAt(x - e, z)) / (2 * e), 1, -(heightAt(x, z + e) - heightAt(x, z - e)) / (2 * e)).normalize();
      exRay.origin.set(x, g, z).addScaledVector(exN, dist); exRay.direction.copy(exN).negate();
      return !b.raycastFirst(exRay, THREE.DoubleSide, 0, dist - 0.01);
    };
    const pm = pocketMap(ring, heightAt, { waterY: layout.WATER_Y, exposed });
    if (pm) { pm.clear = (x, z, dist) => exposed(x, z, pm.at(x, z).sid, dist); pm.stats.bvh = bvhOf.size; }
    if (pm) {
      ctx.registry.ctPocket = pm;
      const rp = rng(7411), wedge = [], pclods = [], pchips = [], roots = [];
      // p1c: debris is only readable up close (1-4 cm): full within 4 m of a path / first-person POI, sparse to 10 m, none beyond
      const pdist = pathDistFn(layout), rt = rng(7412);
      for (const P of ring) {
        if (P.granite) continue;
        const qd = pm.at(P.x + P.nx * 0.05, P.z + P.nz * 0.05); if (qd.w < 0.25) continue;
        const dp = pdist(P.x, P.z), kd = thinK(dp, 4, 10); if (kd <= 0) continue;
        // p1h: the creases of the steep faces between stones (client view) get the debris; gentle pocket floors less
        const stK = Math.min(1, Math.max(0, (qd.sl - 0.9) / 1.5));
        const k = Math.min(1, qd.w) * PQ[1] * kd * (0.5 + 0.9 * stK);
        // chips WEDGED into the crease (fallen flakes jammed between soil and stone), leaning on the face
        if (rp() < 0.42 * k) {
          const d = 0.004 + 0.03 * rp(), t = (rp() - 0.5) * 0.03, x = P.x + P.nx * d - P.nz * t, z = P.z + P.nz * d + P.nx * t;
          if (!covered(x, z)) wedge.push({ x, z, size: 0.012 + 0.03 * Math.pow(rp(), 1.4), yellow: P.yellow, nx: P.nx, nz: P.nz, dp, cv: 24, key: dp - 1.5 * Math.min(1, qd.w) });
        }
        // root fibres leaving the crease (roots follow the stone face, then run out over the humus)
        if (rp() < 0.035 * k) roots.push({ x: P.x + P.nx * 0.006, z: P.z + P.nz * 0.006, yaw: Math.atan2(P.nx, P.nz) + (rp() - 0.5) * 1.6, len: 0.08 + 0.13 * rp(), v: Math.floor(rp() * 3), dp, cv: 65, key: dp - 1.5 * Math.min(1, qd.w) });
      }
      // pocket interior: damp humus lumps and a few loose chips, 7 cm jittered grid
      for (let z = pm.z0; z < pm.z0 + pm.nz * pm.res; z += 0.07) for (let x = pm.x0; x < pm.x0 + pm.nx * pm.res; x += 0.07) {
        const jx = x + (rp() - 0.5) * 0.06, jz = z + (rp() - 0.5) * 0.06, qd = pm.at(jx, jz);
        if (qd.w < 0.35 || qd.d < 0.02) continue;
        const dp = pdist(jx, jz), kd = thinK(dp, 4, 10); if (kd <= 0) continue;
        const stK = Math.min(1, Math.max(0, (qd.sl - 0.9) / 1.5));
        const k = qd.w * PQ[1] * kd * (0.5 + 0.9 * stK), u = rp();
        if (u < 0.16 * k) { if (!covered(jx, jz)) pclods.push({ x: jx, z: jz, size: 0.012 + 0.024 * rp(), dp, cv: 12, key: dp - 1.5 * qd.w }); }
        else if (u < 0.22 * k) { if (!covered(jx, jz)) pchips.push({ x: jx, z: jz, size: 0.008 + 0.018 * rp(), yellow: false, dp, cv: 24, key: dp - 1.5 * qd.w }); }
      }
      // p1c: hard cap on the whole debris set (nearest to a path first)
      const nPre = wedge.length + pclods.length + pchips.length + roots.length;
      for (const o of wedge) o.t = 'w'; for (const o of pclods) o.t = 'c'; for (const o of pchips) o.t = 'h'; for (const o of roots) o.t = 'r';
      const cap = capByDistance([...wedge, ...pclods, ...pchips, ...roots], POCKET_BUDGET.debris, rt);
      wedge.length = pclods.length = pchips.length = roots.length = 0;
      for (const o of cap.kept) (o.t === 'w' ? wedge : o.t === 'c' ? pclods : o.t === 'h' ? pchips : roots).push(o);
      await yieldNow();
      const pg = new THREE.Group(); pg.name = 'contact_pockets'; root.add(pg);
      ctx.tag(pg, { noRainOcc: true });
      const addIm = (im, name) => { im.userData.pmGroundRest = true; im.userData.pmNoJunction = true; im.instanceMatrix.needsUpdate = true; im.computeBoundingBox(); im.computeBoundingSphere(); im.name = name; ctx.tag(im, { noCastShadow: true, noPointShadow: true, noRainOcc: true }); pg.add(im); return im; };
      const pout = {};
      // wedged chips: tilted to the slope, then leaned 25-70 deg toward the stone face, a third to half buried
      if (wedge.length) {
        const geo = chipGeometry(21, 0, 0.55, 6.75, 'octa'), im = new THREE.InstancedMesh(geo, mats.taihu, wedge.length), cc = new Float32Array(wedge.length * 3);
        const ax = new THREE.Vector3(), qL = new THREE.Quaternion();
        wedge.forEach((o, i) => {
          const g = heightAt(o.x, o.z);
          p.set(o.x, g + o.size * 0.55 * (0.1 - 0.5 * rp()), o.z);
          e.set((rp() - 0.5) * 0.4, rp() * Math.PI * 2, (rp() - 0.5) * 0.4); q.setFromEuler(e);
          ax.set(o.nz, 0, -o.nx); qL.setFromAxisAngle(ax, -(0.45 + 0.75 * rp())); q.premultiply(qL); q.premultiply(tilt(o.x, o.z));
          s.set(o.size * (0.9 + 0.5 * rp()), o.size * (0.5 + 0.3 * rp()), o.size * (0.75 + 0.4 * rp()));
          m4.compose(p, q, s); im.setMatrixAt(i, m4);
          stoneCol(col, o); col.multiplyScalar(0.78);   // damp: darker than the dry flakes of the open foot
          cc[i * 3] = col.r; cc[i * 3 + 1] = col.g; cc[i * 3 + 2] = col.b;
        });
        geo.setAttribute('aCtCol', new THREE.InstancedBufferAttribute(cc, 3));
        pout.wedge = addIm(im, 'contact_pocket_wedge');
      }
      const mkP = (geo, list, name, colour, fyR, sinkR) => {
        if (!list.length) return null;
        const im = new THREE.InstancedMesh(geo, mats.taihu, list.length), cc = new Float32Array(list.length * 3);
        list.forEach((o, i) => {
          const fy = fyR[0] + (fyR[1] - fyR[0]) * rp(), g = heightAt(o.x, o.z);
          p.set(o.x, g + o.size * fy * (sinkR[0] + (sinkR[1] - sinkR[0]) * rp()), o.z);
          e.set((rp() - 0.5) * 0.7, rp() * Math.PI * 2, (rp() - 0.5) * 0.7); q.setFromEuler(e); q.premultiply(tilt(o.x, o.z));
          s.set(o.size * (0.85 + 0.6 * rp()), o.size * fy, o.size * (0.8 + 0.4 * rp()));
          m4.compose(p, q, s); im.setMatrixAt(i, m4);
          colour(col, o); cc[i * 3] = col.r; cc[i * 3 + 1] = col.g; cc[i * 3 + 2] = col.b;
        });
        geo.setAttribute('aCtCol', new THREE.InstancedBufferAttribute(cc, 3));
        return addIm(im, name);
      };
      // humus lumps: the clod program (kind 10.5 humus with crumbs) darkened ~45 % = wet, fibrous pocket soil
      const clodGeo = (() => { const g = chipGeometry(23, 0, 0.5, 10.5);   /* p1c: 12-vert smooth lumps (1-4 cm) */ g.deleteAttribute('normal'); g.deleteAttribute('uv'); const m = mergeVertices(g, 1e-3); m.computeVertexNormals(); for (let i = 0; i < m.attributes.aRock.count; i++) m.attributes.aRock.setY(i, 0.2); m.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(m.attributes.position.count * 2), 2)); return m; })();
      pout.clods = mkP(clodGeo, pclods, 'contact_pocket_clods', (c) => { const v = 0.5 + 0.12 * rp(); c.setRGB(v, v * 0.93, v * 0.85); }, [0.4, 0.65], [-0.3, 0.05]);
      pout.chips = mkP(chipGeometry(25, 0, 0.6, 6.75, 'octa'), pchips, 'contact_pocket_chips', (c, o) => { stoneCol(c, o); c.multiplyScalar(0.8); }, [0.45, 0.75], [-0.25, 0.2]);
      // root fibres: 3 bent tube shapes, 8-21 cm, 2-5 mm, lying in / dipping under the humus along the slope
      for (let v = 0; v < 3; v++) {
        const list = roots.filter((o) => o.v === v); if (!list.length) continue;
        const geo = rootGeometry(31 + v), n = geo.attributes.position.count;
        const rk = new Float32Array(n * 4); for (let i = 0; i < n; i++) { rk[i * 4] = 0.6; rk[i * 4 + 1] = 0.2; rk[i * 4 + 2] = 6.75; rk[i * 4 + 3] = 0; }
        geo.setAttribute('aRock', new THREE.BufferAttribute(rk, 4));
        const im = new THREE.InstancedMesh(geo, mats.taihu, list.length), cc = new Float32Array(list.length * 3);
        list.forEach((o, i) => {
          p.set(o.x, heightAt(o.x, o.z) + 0.002, o.z);
          e.set(0, o.yaw, 0); q.setFromEuler(e); q.premultiply(tilt(o.x + Math.sin(o.yaw) * 0.06, o.z + Math.cos(o.yaw) * 0.06));
          s.setScalar(o.len); m4.compose(p, q, s); im.setMatrixAt(i, m4);
          const t = 0.06 + 0.04 * rp(); cc[i * 3] = t * 1.25; cc[i * 3 + 1] = t * 0.92; cc[i * 3 + 2] = t * 0.62;
        });
        geo.setAttribute('aCtCol', new THREE.InstancedBufferAttribute(cc, 3));
        pout['roots' + v] = addIm(im, 'contact_pocket_roots' + v);
      }
      let pv = 0; for (const im of Object.values(pout)) if (im) pv += im.geometry.attributes.position.count * im.count;
      stats.pocket = { ...pm.stats, wedge: wedge.length, clods: pclods.length, chips: pchips.length, roots: roots.length, verts: pv, thin: { pre: nPre, capDropped: cap.dropped, budget: POCKET_BUDGET.debris } };
      console.log('[contact] pockets ' + JSON.stringify(stats.pocket));
      pocketGroup = pg;
    }
  }
  return { group, pocketGroup, stats };
}
