// 叠石 — generation worker: runs SDF -> mesh jobs off the main thread.
// Receives its whole batch at once and works through it without waiting for the (busy) main thread.
import { runJob } from './shapes.js';

const buffers = (L) => (L ? [L.pos.buffer, L.normal.buffer, L.rock.buffer, L.uv.buffer, L.index.buffer] : []);
self.onmessage = (e) => {
  globalThis.__RKF = e.data.flags || {};   // r7: A/B switches from the page URL (pool.js)
  const list = e.data.batch || [{ id: e.data.id, job: e.data.job }];
  for (const { id, job } of list) {
    try {
      const t0 = performance.now();
      const out = runJob(job);
      out.ms = performance.now() - t0;
      self.postMessage({ id, out }, [...buffers(out), ...buffers(out.lo)]);
    } catch (err) {
      self.postMessage({ id, error: String((err && err.stack) || err) });
    }
  }
};
