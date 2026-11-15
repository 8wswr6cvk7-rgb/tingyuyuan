// photomode/bvhworker.js — binned-SAH BVH builder (worker, no imports). Produces three-mesh-bvh's packed node
// format (32 B/node: 6 x f32 bounds | leaf: u32 offset, u16 count, u16 0xFFFF | interior: u32 relative right
// child, u32 split axis; left child follows its parent) so the tracer's GLSL traversal reads it unchanged.
//   { op: 'split', bounds: Float32Array(6T), parts: K }  -> top tree + K partitions (ids + bounds)
//   { op: 'build', ids: Uint32Array(n), bounds: Float32Array(6n), leaf, maxDepth } -> { nodes, order (global ids) }
const BINS = 32;
const C_T = 1.0, C_I = 1.25;

function areaOf(b0, b1, b2, b3, b4, b5) { const dx = b3 - b0, dy = b4 - b1, dz = b5 - b2; return dx > 0 && dy >= 0 && dz >= 0 ? dx * dy + dy * dz + dz * dx : 0; }

// scratch (per worker)
const binCnt = new Uint32Array(3 * BINS);
const binB = new Float32Array(3 * BINS * 6);
const accA = new Float32Array(BINS), accN = new Uint32Array(BINS);

/**
 * Find the best SAH split of order[start, start+count) on centroid bins: all three axes binned in ONE pass
 * over the primitives; ranges above 256k primitives are subsampled (a top-level split plane does not need
 * every triangle). Returns { axis, bin, cost, lo, scale } or null; cb = centroid bounds [minx..maxz].
 */
const SUB = 262144;
const axLo = new Float64Array(3), axScale = new Float64Array(3);
function findSplit(order, start, count, bounds, cent, cb, nodeArea) {
  const stride = count > SUB ? Math.ceil(count / SUB) : 1;
  let any = false;
  for (let a = 0; a < 3; a++) {
    const lo = cb[a], ext = cb[a + 3] - lo;
    axLo[a] = lo; axScale[a] = ext > 1e-9 ? BINS / ext : 0;
    if (axScale[a] > 0) any = true;
  }
  if (!any) return null;
  binCnt.fill(0);
  for (let k = 0; k < 3 * BINS; k++) { const o = k * 6; binB[o] = binB[o + 1] = binB[o + 2] = Infinity; binB[o + 3] = binB[o + 4] = binB[o + 5] = -Infinity; }
  const s0 = axScale[0], s1 = axScale[1], s2 = axScale[2], l0 = axLo[0], l1 = axLo[1], l2 = axLo[2];
  for (let i = start, e = start + count; i < e; i += stride) {
    const t = order[i], c = t * 3, s = t * 6;
    const b0x = bounds[s], b0y = bounds[s + 1], b0z = bounds[s + 2], b1x = bounds[s + 3], b1y = bounds[s + 4], b1z = bounds[s + 5];
    for (let a = 0; a < 3; a++) {
      const sc = a === 0 ? s0 : a === 1 ? s1 : s2;
      if (sc === 0) continue;
      let b = ((cent[c + a] - (a === 0 ? l0 : a === 1 ? l1 : l2)) * sc) | 0; if (b >= BINS) b = BINS - 1; else if (b < 0) b = 0;
      const k = a * BINS + b, o = k * 6;
      binCnt[k]++;
      if (b0x < binB[o]) binB[o] = b0x; if (b0y < binB[o + 1]) binB[o + 1] = b0y; if (b0z < binB[o + 2]) binB[o + 2] = b0z;
      if (b1x > binB[o + 3]) binB[o + 3] = b1x; if (b1y > binB[o + 4]) binB[o + 4] = b1y; if (b1z > binB[o + 5]) binB[o + 5] = b1z;
    }
  }
  let best = null;
  const invA = 1 / Math.max(nodeArea, 1e-20);
  for (let a = 0; a < 3; a++) {
    if (axScale[a] === 0) continue;
    let n = 0, x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    for (let b = 0; b < BINS - 1; b++) {
      const c = binCnt[a * BINS + b];
      if (c) {
        const o = (a * BINS + b) * 6;
        n += c;
        if (binB[o] < x0) x0 = binB[o]; if (binB[o + 1] < y0) y0 = binB[o + 1]; if (binB[o + 2] < z0) z0 = binB[o + 2];
        if (binB[o + 3] > x1) x1 = binB[o + 3]; if (binB[o + 4] > y1) y1 = binB[o + 4]; if (binB[o + 5] > z1) z1 = binB[o + 5];
      }
      accN[b] = n; accA[b] = n ? areaOf(x0, y0, z0, x1, y1, z1) : 0;
    }
    n = 0; x0 = y0 = z0 = Infinity; x1 = y1 = z1 = -Infinity;
    for (let b = BINS - 1; b > 0; b--) {
      const c = binCnt[a * BINS + b];
      if (c) {
        const o = (a * BINS + b) * 6;
        n += c;
        if (binB[o] < x0) x0 = binB[o]; if (binB[o + 1] < y0) y0 = binB[o + 1]; if (binB[o + 2] < z0) z0 = binB[o + 2];
        if (binB[o + 3] > x1) x1 = binB[o + 3]; if (binB[o + 4] > y1) y1 = binB[o + 4]; if (binB[o + 5] > z1) z1 = binB[o + 5];
      }
      const nl = accN[b - 1];
      if (nl === 0 || n === 0) continue;
      const cost = C_T + C_I * stride * (accA[b - 1] * nl + areaOf(x0, y0, z0, x1, y1, z1) * n) * invA;
      if (!best || cost < best.cost) best = { axis: a, bin: b - 1, cost, lo: axLo[a], scale: axScale[a] };
    }
  }
  return best;
}

/** partition order[start..) so that bin(centroid[axis]) <= bin comes first; returns left count */
function partition(order, start, count, cent, sp) {
  let i = start, j = start + count - 1;
  const a = sp.axis, lo = sp.lo, scale = sp.scale, bin = sp.bin;
  while (i <= j) {
    let b = ((cent[order[i] * 3 + a] - lo) * scale) | 0; if (b >= BINS) b = BINS - 1;
    if (b <= bin) { i++; continue; }
    const t = order[i]; order[i] = order[j]; order[j] = t; j--;
  }
  return i - start;
}

function rangeBounds(order, start, count, bounds, cent, out, cb) {
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
  let c0 = Infinity, c1 = Infinity, c2 = Infinity, c3 = -Infinity, c4 = -Infinity, c5 = -Infinity;
  for (let i = start, e = start + count; i < e; i++) {
    const t = order[i], s = t * 6, c = t * 3;
    if (bounds[s] < x0) x0 = bounds[s]; if (bounds[s + 1] < y0) y0 = bounds[s + 1]; if (bounds[s + 2] < z0) z0 = bounds[s + 2];
    if (bounds[s + 3] > x1) x1 = bounds[s + 3]; if (bounds[s + 4] > y1) y1 = bounds[s + 4]; if (bounds[s + 5] > z1) z1 = bounds[s + 5];
    const px = cent[c], py = cent[c + 1], pz = cent[c + 2];
    if (px < c0) c0 = px; if (py < c1) c1 = py; if (pz < c2) c2 = pz;
    if (px > c3) c3 = px; if (py > c4) c4 = py; if (pz > c5) c5 = pz;
  }
  out[0] = x0; out[1] = y0; out[2] = z0; out[3] = x1; out[4] = y1; out[5] = z1;
  cb[0] = c0; cb[1] = c1; cb[2] = c2; cb[3] = c3; cb[4] = c4; cb[5] = c5;
}

function centroids(bounds, n) {
  const c = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { const s = i * 6; c[i * 3] = (bounds[s] + bounds[s + 3]) * 0.5; c[i * 3 + 1] = (bounds[s + 1] + bounds[s + 4]) * 0.5; c[i * 3 + 2] = (bounds[s + 2] + bounds[s + 5]) * 0.5; }
  return c;
}

/** median split fallback (identical centroids / degenerate SAH): split the index range in half */
function medianSplit(count) { return Math.max(1, count >> 1); }

function build(ids, bounds, leaf, maxDepth) {
  const n = ids.length;
  const cent = centroids(bounds, n);
  const order = new Uint32Array(n); for (let i = 0; i < n; i++) order[i] = i;
  let cap = Math.max(64, Math.ceil(2 * n / Math.max(1, leaf)) + 64);
  let buf = new ArrayBuffer(cap * 32), f32 = new Float32Array(buf), u32 = new Uint32Array(buf), u16 = new Uint16Array(buf);
  let nodes = 0, maxD = 0, leaves = 0;
  const nb = new Float32Array(6), cb = new Float32Array(6);
  const grow = () => { cap = Math.ceil(cap * 1.5); const nbuf = new ArrayBuffer(cap * 32); new Uint8Array(nbuf).set(new Uint8Array(buf)); buf = nbuf; f32 = new Float32Array(buf); u32 = new Uint32Array(buf); u16 = new Uint16Array(buf); };
  function rec(start, count, depth) {
    if (nodes >= cap) grow();
    const ni = nodes++;
    if (depth > maxD) maxD = depth;
    rangeBounds(order, start, count, bounds, cent, nb, cb);
    for (let k = 0; k < 6; k++) f32[ni * 8 + k] = nb[k];
    let sp = null, nl = 0;
    if (count > leaf && depth < maxDepth) {
      const area = areaOf(nb[0], nb[1], nb[2], nb[3], nb[4], nb[5]);
      sp = findSplit(order, start, count, bounds, cent, cb, area);
      if (sp && sp.cost >= C_I * count && count <= 16) sp = null;          // a leaf is cheaper
      if (sp) { nl = partition(order, start, count, cent, sp); if (nl === 0 || nl === count) sp = null; }
      if (!sp && count > 16) { nl = medianSplit(count); sp = { axis: 0 }; }   // degenerate: force a split
    } else if (count > 65535) { nl = medianSplit(count); sp = { axis: 0 }; }
    if (!sp) {
      u32[ni * 8 + 6] = start; u16[ni * 16 + 14] = count; u16[ni * 16 + 15] = 0xFFFF; leaves++;
      return;
    }
    u32[ni * 8 + 7] = sp.axis;
    rec(start, nl, depth + 1);
    u32[ni * 8 + 6] = nodes - ni;
    rec(start + nl, count - nl, depth + 1);
  }
  rec(0, n, 0);
  const g = new Uint32Array(n); for (let i = 0; i < n; i++) g[i] = ids[order[i]];
  return { nodes: buf.slice(0, nodes * 32), order: g, nodeCount: nodes, maxDepth: maxD, leaves };
}

/**
 * top split: repeatedly split the largest range (binned SAH) until `parts` ranges exist. Records (id, centroid,
 * bounds) are swapped physically during partitioning so every pass over a range is a sequential memory scan
 * (the indirection through a permutation array made the top levels cache-bound: ~3x slower at 15M triangles).
 */
function split(bounds, parts) {
  const n = bounds.length / 6;
  const cent = centroids(bounds, n);
  const ids = new Uint32Array(n); for (let i = 0; i < n; i++) ids[i] = i;
  const identity = ids.slice();                         // findSplit / rangeBounds read through order[i] = i
  const nb = new Float32Array(6), cb = new Float32Array(6);
  const partitionRecords = (start, count, sp) => {
    let i = start, j = start + count - 1;
    const a = sp.axis, lo = sp.lo, scale = sp.scale, bin = sp.bin;
    while (i <= j) {
      let b = ((cent[i * 3 + a] - lo) * scale) | 0; if (b >= BINS) b = BINS - 1;
      if (b <= bin) { i++; continue; }
      let t = ids[i]; ids[i] = ids[j]; ids[j] = t;
      for (let k = 0; k < 3; k++) { t = cent[i * 3 + k]; cent[i * 3 + k] = cent[j * 3 + k]; cent[j * 3 + k] = t; }
      for (let k = 0; k < 6; k++) { t = bounds[i * 6 + k]; bounds[i * 6 + k] = bounds[j * 6 + k]; bounds[j * 6 + k] = t; }
      j--;
    }
    return i - start;
  };
  const tree = [];
  const mk = (start, count) => { rangeBounds(identity, start, count, bounds, cent, nb, cb); tree.push({ start, count, b: Array.from(nb), cb: Array.from(cb), part: -1, l: -1, r: -1, axis: 0 }); return tree.length - 1; };
  const open = [mk(0, n)];
  while (open.length < parts) {
    open.sort((a, b) => tree[b].count - tree[a].count);
    const k = open[0], t = tree[k];
    if (t.count < 4096) break;
    const area = areaOf(...t.b);
    let sp = findSplit(identity, t.start, t.count, bounds, cent, Float32Array.from(t.cb), area);
    let nl = sp ? partitionRecords(t.start, t.count, sp) : 0;
    if (!sp || nl === 0 || nl === t.count) { nl = t.count >> 1; sp = { axis: 0 }; }
    t.axis = sp.axis;
    t.l = mk(t.start, nl); t.r = mk(t.start + nl, t.count - nl);
    open.shift(); open.push(t.l, t.r);
  }
  // depth of every partition root in the top tree (subtree depth budget)
  const depthOf = new Map([[0, 0]]);
  for (let k = 0; k < tree.length; k++) { const t = tree[k]; if (t.l >= 0) { depthOf.set(t.l, depthOf.get(k) + 1); depthOf.set(t.r, depthOf.get(k) + 1); } }
  const out = [], transfer = [], depth = [];
  for (const k of open) {
    const t = tree[k];
    t.part = out.length;
    const pid = ids.slice(t.start, t.start + t.count), bb = bounds.slice(t.start * 6, (t.start + t.count) * 6);
    out.push({ ids: pid, bounds: bb });
    depth.push(depthOf.get(k) || 0);
    transfer.push(pid.buffer, bb.buffer);
  }
  return { tree: tree.map((t) => ({ b: t.b, l: t.l, r: t.r, axis: t.axis, part: t.part })), parts: out, transfer, depth };
}

self.onmessage = (e) => {
  const d = e.data;
  try {
    if (d.op === 'ping') return;
    if (d.op === 'split') {
      const t0 = performance.now();
      const r = split(d.bounds, d.parts);
      self.postMessage({ id: d.id, tree: r.tree, parts: r.parts, depth: r.depth, ms: Math.round(performance.now() - t0) }, r.transfer);
    } else if (d.op === 'build') {
      const r = build(d.ids, d.bounds, d.leaf || 4, d.maxDepth || 48);
      self.postMessage({ id: d.id, nodes: r.nodes, order: r.order, nodeCount: r.nodeCount, maxDepth: r.maxDepth, leaves: r.leaves }, [r.nodes, r.order.buffer]);
    }
  } catch (err) { self.postMessage({ id: d.id, error: String(err && err.stack || err) }); }
};
