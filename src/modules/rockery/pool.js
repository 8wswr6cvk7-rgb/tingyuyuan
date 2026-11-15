// 叠石 — worker pool. Jobs are pure data; results are mesh payloads (typed arrays).
// runAll() pre-assigns every job to a worker (longest-processing-time first, balanced by estimated cost) and posts
// each worker its whole batch in one message, so workers never sit idle waiting for a busy main thread to hand out
// the next job. Falls back to the main thread if workers are unavailable or a job fails.
let fallbackRun = null;
// r7: A/B switches for the generators (URL params starting with 'rk', e.g. ?rkpend=0 / ?rksky=0), handed to every worker
// with its batch (workers cannot see the page URL); shapes.js / sdfmesh.js read them through globalThis.__RKF
const RKF = {};
try { if (typeof location !== 'undefined') for (const [k, v] of new URLSearchParams(location.search)) if (/^(rk|ctjoin$)/.test(k)) RKF[k] = v; /* + r7 s3 contact ?ctjoin: the compound seam bake */ } catch (e) { /* no location */ }
async function runLocal(job) {
  globalThis.__RKF = RKF;
  if (!fallbackRun) fallbackRun = (await import('./shapes.js')).runJob;
  const t0 = performance.now();
  const out = fallbackRun(job);
  out.ms = performance.now() - t0;
  return out;
}

export function createPool(size) {
  const hc = (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) || 4;
  const n = Math.max(1, Math.min(size ?? hc - 2, 10));
  const workers = [];
  try {
    for (let i = 0; i < n; i++) workers.push({ w: new Worker(new URL('./worker.js', import.meta.url), { type: 'module' }), load: 0, dead: false, open: new Set() });
  } catch (e) {
    console.warn('[rockery] workers unavailable, generating on main thread', e);
    workers.length = 0;
  }
  const pending = new Map();
  let nextId = 1;
  const settleLocal = (p) => runLocal(p.job).then(p.resolve, p.reject);
  for (const W of workers) {
    W.w.onmessage = (e) => {
      const { id, out, error } = e.data;
      const p = pending.get(id); if (!p) return;
      pending.delete(id); W.open.delete(id);
      if (error) { console.warn('[rockery] worker job failed, retrying locally', error); settleLocal(p); } else p.resolve(out);
    };
    W.w.onerror = (ev) => {
      ev.preventDefault?.();
      console.warn('[rockery] worker error', ev.message || ev);
      W.dead = true;
      for (const id of W.open) { const p = pending.get(id); if (p) { pending.delete(id); settleLocal(p); } }
      W.open.clear();
    };
  }
  return {
    size: workers.length,
    /** runAll([{ job, cost }]) -> Promise[] (same order). */
    runAll(items) {
      const promises = items.map((it) => new Promise((resolve, reject) => { it._p = { job: it.job, resolve, reject }; }));
      if (!workers.length) { for (const it of items) settleLocal(it._p); return promises; }
      const order = items.map((it, i) => i).sort((a, b) => (items[b].cost || 1) - (items[a].cost || 1));
      const batches = workers.map(() => []);
      for (const i of order) {
        let best = 0;
        for (let k = 1; k < workers.length; k++) if (workers[k].load < workers[best].load) best = k;
        const id = nextId++;
        workers[best].load += items[i].cost || 1;
        workers[best].open.add(id);
        pending.set(id, items[i]._p);
        batches[best].push({ id, job: items[i].job });
      }
      workers.forEach((W, k) => { if (batches[k].length) W.w.postMessage({ batch: batches[k], flags: RKF }); });
      return promises;
    },
    dispose() { for (const W of workers) W.w.terminate(); },
  };
}
