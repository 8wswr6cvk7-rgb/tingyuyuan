// 叠石接缝 ROCK-TO-ROCK JOINS (r7 s3 GROUND, ?ctjoin, DEFAULT OFF; design shots/r7/s3/ground/step3/rockjoin_design.md).
// P0: the seam DATA for stones that are separate meshes (library instances, and an instance against a compound mass). Compound
// masses get their own internal seams exactly from their SDF (rockery/shapes.js genCompound, join attribute).
// Per vertex of every stone that has a neighbour within R:
//   gap   (m) signed distance to the nearest OTHER stone's surface (< 0: inside it = hidden skin), capped at R
//   open  [-1, 1] the crevice's bisector . up (> 0: the join opens to the sky -> fill, < 0: an under-cut / overhang joint)
//   above 1 when that nearest point lies above this vertex (the neighbour drains onto this face -> damp / stain run-on)
//   other index of that neighbour (-1 = none)
// Pure data: nothing in the scene changes here. three-mesh-bvh closest-point queries, only for vertices inside the
// neighbour's box + R.
import * as THREE from 'three';
import { MeshBVH } from 'three-mesh-bvh';
const PARAMS = typeof location !== 'undefined' ? new URLSearchParams(location.search) : new URLSearchParams('');
export const JOIN_ON = PARAMS.has('ctjoin') && PARAMS.get('ctjoin') !== '0';
export const JOIN_R = 0.2;

function boxOf(p) {
  const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i += 3) for (let a = 0; a < 3; a++) { const v = p[i + a]; if (v < b[a]) b[a] = v; if (v > b[a + 3]) b[a + 3] = v; }
  return b;
}
const boxGap = (a, b) => Math.max(a[0] - b[3], b[0] - a[3], a[1] - b[4], b[1] - a[4], a[2] - b[5], b[2] - a[5], 0);

/**
 * stones: [{ key, pos: Float32Array (WORLD xyz), normal: Float32Array (world, unit), index: Uint32Array | Uint16Array | null }]
 * opts: { R = .2 (m), touch = .03 (a pair = closest approach below this), only: Set of stone indices to bake (default all) }
 * returns { per: [{ gap, open, above, other } | null], pairs: [{ a, b, min }], stats }
 */
export function bakeJoins(stones, opts = {}) {
  const R = opts.R ?? JOIN_R, touch = opts.touch ?? 0.03, only = opts.only || null;
  const t0 = (typeof performance !== 'undefined' ? performance : Date).now();
  const boxes = stones.map((s) => boxOf(s.pos));
  const cand = [];
  for (let i = 0; i < stones.length; i++) for (let j = i + 1; j < stones.length; j++) if (boxGap(boxes[i], boxes[j]) < R) cand.push([i, j]);
  const bvh = new Map();
  const bvhOf = (k) => {
    let b = bvh.get(k);
    if (!b) {
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(stones[k].pos, 3));
      // MeshBVH REORDERS the index in place: instances of one library stone share that array, so each BVH gets its own copy
      // (and the face lookups below read the copy)
      if (stones[k].index) g.setIndex(new THREE.BufferAttribute(stones[k].index.slice(), 1));
      b = new MeshBVH(g); bvh.set(k, b);
    }
    return b;
  };
  const per = stones.map((s, k) => (only && !only.has(k) ? null : null));
  const getPer = (k) => {
    if (!per[k]) { const nv = stones[k].pos.length / 3; per[k] = { gap: new Float32Array(nv).fill(R), open: new Float32Array(nv), above: new Uint8Array(nv), other: new Int16Array(nv).fill(-1), ndot: new Float32Array(nv).fill(1) }; }
    return per[k];
  };
  const v = new THREE.Vector3(), tgt = { point: new THREE.Vector3(), distance: 0, faceIndex: 0 }, nB = new THREE.Vector3(), e1 = new THREE.Vector3(), e2 = new THREE.Vector3();
  const pa = new THREE.Vector3(), pb = new THREE.Vector3(), pc = new THREE.Vector3();
  let queries = 0, hits = 0;
  const ray = new THREE.Ray(new THREE.Vector3(), new THREE.Vector3(0.021, 1, 0.013).normalize());
  const pairMin = new Map();
  const side = (A, B) => {
    if (only && !only.has(A)) return;
    const SA = stones[A], SB = stones[B], bb = boxes[B], P = getPer(A), bv = bvhOf(B);
    const pB = SB.pos, iB = bv.geometry.index ? bv.geometry.index.array : null;
    let mn = Infinity;
    for (let k = 0, nv = SA.pos.length / 3; k < nv; k++) {
      const x = SA.pos[k * 3], y = SA.pos[k * 3 + 1], z = SA.pos[k * 3 + 2];
      if (x < bb[0] - R || x > bb[3] + R || y < bb[1] - R || y > bb[4] + R || z < bb[2] - R || z > bb[5] + R) continue;
      queries++;
      v.set(x, y, z);
      if (!bv.closestPointToPoint(v, tgt, 0, R)) continue;
      hits++;
      const f = tgt.faceIndex * 3, a = iB ? iB[f] : f, b = iB ? iB[f + 1] : f + 1, c = iB ? iB[f + 2] : f + 2;
      pa.fromArray(pB, a * 3); pb.fromArray(pB, b * 3); pc.fromArray(pB, c * 3);
      nB.crossVectors(e1.subVectors(pb, pa), e2.subVectors(pc, pa)).normalize();
      let d = tgt.distance;
      // inside the neighbour (hidden skin)? ray PARITY straight up (slightly skewed: no grazing), not the nearest face's normal
      // (wrong at edges and inside worm holes); an upward ray also works for compounds clipped open at the ground
      ray.origin.set(x, y, z); if (bv.raycast(ray, THREE.DoubleSide).length & 1) d = -d;
      if (d < mn) mn = d;
      if (d < P.gap[k]) {
        P.gap[k] = d; P.other[k] = B;
        const nx = SA.normal[k * 3] + nB.x, ny = SA.normal[k * 3 + 1] + nB.y, nz = SA.normal[k * 3 + 2] + nB.z, l = Math.hypot(nx, ny, nz) || 1;
        P.open[k] = ny / l;
        P.ndot[k] = SA.normal[k * 3] * nB.x + SA.normal[k * 3 + 1] * nB.y + SA.normal[k * 3 + 2] * nB.z;   // ~1: the surfaces run together (no crevice)
        P.above[k] = tgt.point.y > y + 0.01 ? 1 : 0;
      }
    }
    const key = A < B ? A + ',' + B : B + ',' + A;
    pairMin.set(key, Math.min(pairMin.get(key) ?? Infinity, mn));
  };
  for (const [i, j] of cand) { side(i, j); side(j, i); }
  const pairs = [];
  for (const [key, mn] of pairMin) if (mn < touch) { const [a, b] = key.split(',').map(Number); pairs.push({ a, b, min: +mn.toFixed(4) }); }
  // seam length: the band of triangles whose 3 vertices lie within +-1 cm of the neighbour, area / 2 cm
  let band = 0, seamV = 0, hidden = 0;
  for (let k = 0; k < stones.length; k++) {
    const P = per[k]; if (!P) continue;
    const S = stones[k], I = S.index, nt = I ? I.length / 3 : S.pos.length / 9;
    for (let q = 0; q < P.gap.length; q++) { if (P.gap[q] < 0) hidden++; else if (P.gap[q] < 0.02) seamV++; }
    for (let t = 0; t < nt; t++) {
      const a = I ? I[t * 3] : t * 3, b = I ? I[t * 3 + 1] : t * 3 + 1, c = I ? I[t * 3 + 2] : t * 3 + 2;
      if (Math.abs(P.gap[a]) > 0.01 || Math.abs(P.gap[b]) > 0.01 || Math.abs(P.gap[c]) > 0.01) continue;
      pa.fromArray(S.pos, a * 3); pb.fromArray(S.pos, b * 3); pc.fromArray(S.pos, c * 3);
      band += 0.5 * e1.subVectors(pb, pa).cross(e2.subVectors(pc, pa)).length();
    }
  }
  const ms = Math.round((typeof performance !== 'undefined' ? performance : Date).now() - t0);
  return { per, pairs, stats: { stones: stones.length, candidates: cand.length, pairs: pairs.length, queries, hits, seamVerts: seamV, hiddenVerts: hidden, seamM: +(band / 0.02 / 2).toFixed(1), ms } };
}

// ------------------------------------------------------------------ P1 / P2: the whole bake for the page (runs in joinworker.js)
const hashU = (a, b, c, s) => { let h = (Math.imul(a | 0, 0x8da6b343) ^ Math.imul(b | 0, 0xd8163841) ^ Math.imul(c | 0, 0xcb1ab31f) ^ Math.imul(s | 0, 0x2c1b3c6d)) >>> 0;
  h ^= h >>> 16; h = Math.imul(h, 0x7feb352d) >>> 0; h ^= h >>> 15; h = Math.imul(h, 0x846ca68b) >>> 0; h ^= h >>> 16; return (h >>> 8) / 16777216; };
export const JOIN_TEX_W = 2048;   // the data texture's width (material.js reads texel i at (i & 2047, i >> 11))
/**
 * inp: { lib: { [id]: { pos, normal, index } } (library HI geometry, local), inst: [{ id, m: 16 floats }] (every instance),
 *        comps: [{ key, pos, normal, index, join: Float32Array(2 nv) (shapes.js gap / open), lo: { pos, join } | null }], waterY, R }
 * returns { tex: Uint8Array RGBA per texel (rows of 2048), rows, base: Int32Array(inst) (-1 = no data), comps: [{ key, hi, lo }],
 *           soil: Float32Array 7 per blob (x y z sx sy sz yaw), spall: Float32Array 7 per chip (x y z s rx ry rz), cluster: Int32Array(inst), stats }
 * Per vertex RGBA8: R seam (255 at / inside the neighbour, 0 at R), G open (.5 + .5 bisector.y), B fill (255 at / under the crevice's
 * soil fill, 0 at 25 cm above it or none), A neighbour above 255 / below 128 / none 0.
 */
export function bakeAll(inp) {
  const now = () => (typeof performance !== 'undefined' ? performance : Date).now(), T0 = now();
  const R = inp.R ?? JOIN_R, WY = inp.waterY ?? -0.55, lib = inp.lib, inst = inp.inst, comps = inp.comps || [];
  // ---- world boxes (instances from their library box corners), candidate pairs
  const libBox = {};
  for (const id in lib) libBox[id] = boxOf(lib[id].pos);
  const v = new THREE.Vector3(), m4 = new THREE.Matrix4(), nm = new THREE.Matrix3();
  const iBox = inst.map((I) => {
    const b = libBox[I.id]; if (!b) return null;
    m4.fromArray(I.m); const o = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (let c = 0; c < 8; c++) { v.set(c & 1 ? b[3] : b[0], c & 2 ? b[4] : b[1], c & 4 ? b[5] : b[2]).applyMatrix4(m4); for (let a = 0; a < 3; a++) { const x = v.getComponent(a); if (x < o[a]) o[a] = x; if (x > o[a + 3]) o[a + 3] = x; } }
    return o;
  });
  const cBox = comps.map((C) => boxOf(C.pos));
  const want = new Set(), wantC = new Set();
  for (let i = 0; i < inst.length; i++) {
    if (!iBox[i]) continue;
    for (let j = i + 1; j < inst.length; j++) if (iBox[j] && boxGap(iBox[i], iBox[j]) < R) { want.add(i); want.add(j); }
    for (let c = 0; c < comps.length; c++) if (boxGap(iBox[i], cBox[c]) < R) { want.add(i); wantC.add(c); }
  }
  // ---- the stones of the bake: wanted instances in world space, then the compounds they touch (neighbours only)
  const stones = [], sInst = [], only = new Set();
  for (const i of [...want].sort((a, b) => a - b)) {
    const L = lib[inst[i].id], nv = L.pos.length / 3, pos = new Float32Array(nv * 3), nor = new Float32Array(nv * 3);
    m4.fromArray(inst[i].m); nm.getNormalMatrix(m4);
    for (let k = 0; k < nv; k++) { v.fromArray(L.pos, k * 3).applyMatrix4(m4).toArray(pos, k * 3); v.fromArray(L.normal, k * 3).applyMatrix3(nm).normalize().toArray(nor, k * 3); }
    only.add(stones.length); sInst.push(i); stones.push({ key: 'i' + i, pos, normal: nor, index: L.index });
  }
  const nI = stones.length;
  for (const c of [...wantC].sort((a, b) => a - b)) stones.push({ key: 'c' + comps[c].key, pos: comps[c].pos, normal: comps[c].normal, index: comps[c].index });
  const tW = now();
  const B = bakeJoins(stones, { only, R });
  const tB = now();
  // ---- clusters of joined instances (union-find)
  const par = new Int32Array(inst.length).map((_, k) => k), fd = (x) => { while (par[x] !== x) { par[x] = par[par[x]]; x = par[x]; } return x; };
  for (const P of B.pairs) if (P.a < nI && P.b < nI) par[fd(sInst[P.a])] = fd(sInst[P.b]);
  const inPair = new Set(); for (const P of B.pairs) { if (P.a < nI) inPair.add(sInst[P.a]); if (P.b < nI) inPair.add(sInst[P.b]); }
  const cluster = new Int32Array(inst.length).fill(-1); for (const i of inPair) cluster[i] = fd(i);
  // ---- seam points that open to the sky (above the water line + 2 cm) -> crevice fill, one per 4 cm cell
  const cell = new Map(), pts = [], CELL = inp.cell ?? 0.12;
  const addPt = (x, y, z) => { if (y < WY + 0.02) return; const k = Math.floor(x / CELL) + ',' + Math.floor(y / CELL) + ',' + Math.floor(z / CELL); if (cell.has(k)) return; cell.set(k, 1); pts.push(x, y, z); };
  // G9 (?ctgeo): the same up-facing seam points on an 8 cm cell, with the face normal and the gap -> contact/g9geo.js seamPieces
  const cell8 = new Map(), seam = [];
  const addSeam = (x, y, z, nx, ny, nz, g) => { if (y < WY + 0.02) return; const k = Math.floor(x / 0.08) + ',' + Math.floor(y / 0.08) + ',' + Math.floor(z / 0.08); if (cell8.has(k)) return; cell8.set(k, 1); seam.push(x, y, z, nx, ny, nz, g); };
  for (let s = 0; s < nI; s++) {
    const P = B.per[s], p = stones[s].pos; if (!P) continue;
    const nn = stones[s].normal;
    for (let k = 0; k < P.gap.length; k++) if (P.gap[k] >= 0 && P.gap[k] < 0.012 && P.open[k] > 0.3 && P.ndot[k] < 0.6) { addPt(p[k * 3], p[k * 3 + 1], p[k * 3 + 2]); addSeam(p[k * 3], p[k * 3 + 1], p[k * 3 + 2], nn[k * 3], nn[k * 3 + 1], nn[k * 3 + 2], P.gap[k]); }
  }
  for (const C of comps) { const J = C.join, p = C.pos, nn = C.normal; if (!J) continue; for (let k = 0; k < p.length / 3; k++) if (J[k * 2] < 0.012 && J[k * 2 + 1] > 0.3) { addPt(p[k * 3], p[k * 3 + 1], p[k * 3 + 2]); if (nn) addSeam(p[k * 3], p[k * 3 + 1], p[k * 3 + 2], nn[k * 3], nn[k * 3 + 1], nn[k * 3 + 2], J[k * 2]); } }
  // ---- blobs (soil wedge, overlapping, flattened) + wedged spalls
  const soil = [], spall = [];
  for (let q = 0; q < pts.length; q += 3) {
    const x = pts[q], y = pts[q + 1], z = pts[q + 2], ix = Math.round(x * 100), iy = Math.round(y * 100), iz = Math.round(z * 100);
    const h = (s) => hashU(ix, iy, iz, s);
    // crumbs of soil / humus (1-2 cm, half sunk on the joint) and wedged spalls: the fill ITSELF is the junction shading (jnH)
    const r = 0.008 + 0.012 * h(1);
    if (h(15) < 0.55) soil.push(x + (h(2) - 0.5) * 0.01, y - 0.25 * r, z + (h(3) - 0.5) * 0.01, r * (1.0 + 0.3 * h(4)), r * (0.6 + 0.2 * h(5)), r * (0.9 + 0.3 * h(6)), h(7) * 6.2832);
    if (h(8) < 0.22) { const s = 0.012 + 0.018 * h(9); spall.push(x + (h(10) - 0.5) * 0.02, y + 0.3 * s, z + (h(11) - 0.5) * 0.02, s, h(12) * 6.28, h(13) * 6.28, h(14) * 6.28); }
  }
  const NB = soil.length / 7;
  // the crevice fill (one mechanism with the ground junction): in a joint that opens to the sky the soil surface stands about .8 x
  // the rock-rock gap above this point, so jnH = .8 gap (material.js reads jnH = (1 - B) x .25 m)
  const fillOf = (g) => (g * 0.8 >= 0.25 ? 0 : Math.max(1, Math.round(255 * (1 - (g * 0.8) / 0.25))));
  // ---- pack: instances -> texture rows, compounds -> attributes
  let total = 0; const base = new Int32Array(inst.length).fill(-1);
  for (let s = 0; s < nI; s++) if (B.per[s]) { base[sInst[s]] = total; total += B.per[s].gap.length; }
  const rows = Math.max(1, Math.ceil(total / JOIN_TEX_W)), tex = new Uint8Array(rows * JOIN_TEX_W * 4);
  let filled = 0;
  for (let s = 0; s < nI; s++) {
    const P = B.per[s]; if (!P) continue;
    const o0 = base[sInst[s]], p = stones[s].pos;
    for (let k = 0; k < P.gap.length; k++) {
      const g = P.gap[k], o = (o0 + k) * 4; if (P.other[k] < 0) continue;
      tex[o] = g < 0 ? 255 : Math.round(255 * (1 - Math.min(1, g / R)));
      tex[o + 1] = Math.round(255 * (0.5 + 0.5 * P.open[k]));
      const f = g >= 0 && P.open[k] > 0.3 && P.ndot[k] < 0.6 && p[k * 3 + 1] > WY + 0.02 ? fillOf(g) : 0; tex[o + 2] = f; if (f) filled++;
      tex[o + 3] = P.above[k] ? 255 : 128;
    }
  }
  const cOut = comps.map((C) => {
    const pack = (pos, J) => {
      if (!J) return null; const nv = pos.length / 3, a = new Uint8Array(nv * 4);
      for (let k = 0; k < nv; k++) { const g = J[k * 2]; if (g >= R) continue; const o = k * 4;
        a[o] = Math.round(255 * (1 - Math.min(1, g / R))); a[o + 1] = Math.round(255 * (0.5 + 0.5 * Math.max(-1, Math.min(1, J[k * 2 + 1])))); a[o + 2] = J[k * 2 + 1] > 0.3 && pos[k * 3 + 1] > WY + 0.02 ? fillOf(g) : 0; a[o + 3] = 128; }
      return a;
    };
    return { key: C.key, hi: pack(C.pos, C.join), lo: C.lo ? pack(C.lo.pos, C.lo.join) : null };
  });
  const stats = { ...B.stats, instances: nI, inPair: inPair.size, clusters: new Set([...inPair].map((i) => cluster[i])).size, seamPts: pts.length / 3, soil: NB, spall: spall.length / 7, texels: total, texMB: +(tex.length / 1048576).toFixed(1), fillVerts: filled,
    ms: { world: Math.round(tW - T0), bake: Math.round(tB - tW), rest: Math.round(now() - tB) } };
  return { tex, rows, base, comps: cOut, soil: new Float32Array(soil), spall: new Float32Array(spall), seam: new Float32Array(seam), cluster, stats };
}
