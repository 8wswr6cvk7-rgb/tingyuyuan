// ROCK JOINS (?ctjoin): the seam bake off the main thread (contact/joins.js bakeAll; ~20 s of BVH queries for the garden).
import { bakeAll } from './joins.js';
self.onmessage = (e) => {
  try {
    const out = bakeAll(e.data);
    const tr = [out.tex.buffer, out.base.buffer, out.soil.buffer, out.spall.buffer, out.cluster.buffer, out.seam.buffer];
    for (const c of out.comps) { if (c.hi) tr.push(c.hi.buffer); if (c.lo) tr.push(c.lo.buffer); }
    self.postMessage({ out }, tr);
  } catch (err) { self.postMessage({ error: String((err && err.stack) || err) }); }
};
