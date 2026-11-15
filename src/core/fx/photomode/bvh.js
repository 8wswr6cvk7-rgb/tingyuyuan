// photomode/bvh.js — parallel binned-SAH BVH for ~15-20M triangles in a few seconds.
// three-mesh-bvh's own SAH build needs ~30 s per million triangles here, which is far too slow for the full
// garden. This splits the triangle set top-down (SAH) into many partitions in one worker, builds every
// partition in a worker pool, and stitches the subtrees into ONE root in three-mesh-bvh's packed node format.
// The result is a minimal BVH-like object accepted by MeshBVHUniformStruct.updateFrom().
const BYTES = 32;
const PM_TRACE = typeof location !== 'undefined' && /[?&]pmtrace=1/.test(location.search);   // r6: performance marks 'pm:<step>' for long-task attribution
const pmMark = (l) => { if (PM_TRACE) performance.mark('pm:' + l); };

function spawn() { return new Worker(new URL('./bvhworker.js', import.meta.url), { type: 'module' }); }
/** spawn the pool early (module fetch + compile overlaps the scene conversion) */
export function createPool() {
  const P = Math.max(2, Math.min(16, (navigator.hardwareConcurrency || 8) - 2));
  const workers = Array.from({ length: P }, spawn);
  for (const w of workers) w.postMessage({ op: 'ping' });
  return workers;
}

function call(worker, msg, transfer) {
  return new Promise((resolve, reject) => {
    const id = Math.random();
    const on = (e) => {
      if (e.data.id !== id) return;
      worker.removeEventListener('message', on);
      if (e.data.error) reject(new Error(e.data.error)); else resolve(e.data);
    };
    worker.addEventListener('message', on);
    worker.onerror = (e) => reject(new Error(e.message || 'worker error'));
    worker.postMessage({ ...msg, id }, transfer || []);
  });
}

/**
 * geometry: BufferGeometry with position + index (world space). Returns { bvh, stats }.
 * progress(frac, text)
 */
export async function buildBVHParallel(geometry, { leaf = 4, maxDepth = 56, progress, pool = null } = {}) {
  const pos = geometry.attributes.position.array, idx = geometry.index.array;
  const T = idx.length / 3;
  const t0 = performance.now();
  pmMark('bvh:bounds');
  // ---- triangle bounds
  const bounds = new Float32Array(T * 6);
  let tB = performance.now();
  for (let t = 0; t < T; t++) {
    const a = idx[t * 3] * 3, b = idx[t * 3 + 1] * 3, c = idx[t * 3 + 2] * 3;
    const ax = pos[a], ay = pos[a + 1], az = pos[a + 2], bx = pos[b], by = pos[b + 1], bz = pos[b + 2], cx = pos[c], cy = pos[c + 1], cz = pos[c + 2];
    const s = t * 6;
    bounds[s] = Math.min(ax, bx, cx); bounds[s + 1] = Math.min(ay, by, cy); bounds[s + 2] = Math.min(az, bz, cz);
    bounds[s + 3] = Math.max(ax, bx, cx); bounds[s + 4] = Math.max(ay, by, cy); bounds[s + 5] = Math.max(az, bz, cz);
    if ((t & 0x3ffff) === 0 && t && performance.now() - tB > 40) { progress?.(0.05 * t / T, '三角形包围盒'); await new Promise((r) => setTimeout(r, 0)); tB = performance.now(); }
  }
  const tb = performance.now();
  const workers = pool || createPool();
  const P = workers.length;
  const K = Math.max(P * 3, Math.min(96, Math.ceil(T / 150000)));
  try {
    progress?.(0.08, `划分 ${K} 区`);
    const sp = await call(workers[0], { op: 'split', bounds, parts: K }, [bounds.buffer]);
    const ts = performance.now();
    // ---- build partitions in the pool (largest first)
    const jobs = sp.parts.map((p, i) => ({ i, p })).sort((a, b) => b.p.ids.length - a.p.ids.length);
    const results = new Array(sp.parts.length);
    let done = 0, doneTris = 0;
    await Promise.all(workers.map(async (w) => {
      for (;;) {
        const job = jobs.shift();
        if (!job) return;
        const n = job.p.ids.length;
        results[job.i] = await call(w, { op: 'build', ids: job.p.ids, bounds: job.p.bounds, leaf, maxDepth: maxDepth - sp.depth[job.i] }, [job.p.ids.buffer, job.p.bounds.buffer]);
        done++; doneTris += n;
        progress?.(0.1 + 0.85 * doneTris / T, `构建 BVH ${done}/${sp.parts.length}`);
      }
    }));
    const tbuild = performance.now(); pmMark('bvh:stitch');
    // ---- stitch: DFS over the top tree, subtrees copied verbatim (relative child offsets stay valid)
    const tree = sp.tree;
    let topInternal = 0; for (const n of tree) if (n.part < 0 && n.l >= 0) topInternal++;
    let total = topInternal; for (const r of results) total += r.nodeCount;
    const buf = new ArrayBuffer(total * BYTES);
    const f32 = new Float32Array(buf), u32 = new Uint32Array(buf), u16 = new Uint16Array(buf);
    const indirect = new Uint32Array(T);
    let nodePtr = 0, triPtr = 0, maxD = 0, tY = performance.now();
    // r6: async DFS, yielding between partitions (one task copied ~18 M nodes: 180-190 ms, CONTRACT 11.9)
    const visit = async (k, depth) => {
      const n = tree[k];
      const ni = nodePtr;
      if (n.part >= 0) {
        const r = results[n.part];
        const src = new Uint32Array(r.nodes), src16 = new Uint16Array(r.nodes);
        u32.set(src, ni * 8);
        for (let j = 0; j < r.nodeCount; j++) if (src16[j * 16 + 15] === 0xFFFF) u32[(ni + j) * 8 + 6] += triPtr;
        indirect.set(r.order, triPtr);
        triPtr += r.order.length; nodePtr += r.nodeCount;
        maxD = Math.max(maxD, depth + r.maxDepth);
        if (performance.now() - tY > 40) { await new Promise((res) => setTimeout(res, 0)); tY = performance.now(); }
        return;
      }
      nodePtr++;
      for (let i = 0; i < 6; i++) f32[ni * 8 + i] = n.b[i];
      u32[ni * 8 + 7] = n.axis;
      await visit(n.l, depth + 1);
      u32[ni * 8 + 6] = nodePtr - ni;
      await visit(n.r, depth + 1);
    };
    await visit(0, 0);
    void u16; pmMark('bvh:end');
    const stats = { triangles: T, nodes: total, parts: results.length, workers: P, maxDepth: maxD, leaves: results.reduce((s, r) => s + r.leaves, 0),
      ms: { bounds: Math.round(tb - t0), split: Math.round(ts - tb), splitWorker: sp.ms, build: Math.round(tbuild - ts), stitch: Math.round(performance.now() - tbuild) } };
    // the object MeshBVHUniformStruct.updateFrom() reads: geometry, _roots, indirect, _indirectBuffer
    const bvh = { geometry, _roots: [buf], indirect: true, _indirectBuffer: indirect };
    return { bvh, stats };
  } finally {
    for (const w of workers) w.terminate();
  }
}
