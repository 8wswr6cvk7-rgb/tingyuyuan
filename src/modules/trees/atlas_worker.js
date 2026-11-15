// Leaf atlas v2 — worker entry: paints atlas strips on an OffscreenCanvas off the main thread.
// r3b: { blades: true } paints the single-leaf blade atlas (true leaf geometry) instead.
import { paintStrip, paintBlades } from './atlas_paint.js';

self.onmessage = (e) => {
  if (e.data.blades) {
    try {
      const out = paintBlades((w, h) => new OffscreenCanvas(w, h));
      const transfer = [];
      for (const L of out.levels) transfer.push(L.color.buffer, L.normal.buffer);
      self.postMessage({ blades: true, out }, transfer);
    } catch (err) {
      self.postMessage({ blades: true, error: String((err && err.stack) || err) });
    }
    return;
  }
  for (const s of e.data.strips) {
    try {
      const out = paintStrip(s, (w, h) => new OffscreenCanvas(w, h));
      const transfer = [];
      for (const L of out.levels) transfer.push(L.color.buffer, L.normal.buffer);
      self.postMessage({ strip: s, out }, transfer);
    } catch (err) {
      self.postMessage({ strip: s, error: String((err && err.stack) || err) });
    }
  }
};
