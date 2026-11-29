// Leaf atlas v2 — orchestrator. Paints the 4 atlas strips in parallel workers (OffscreenCanvas), falls back
// to the main thread, then composes two mip-mapped DataTextures:
//   color  (sRGB RGBA: leaf clusters, coverage-preserving alpha mips)
//   normal (linear RGB: per-leaf tangent normal xy + translucency in B)
import * as THREE from 'three';
import { fetchJSON, loadWebPTexture } from '../../core/baked.js';
import { paintStrip, paintBlades, ATLAS_SIZE, STRIP_H, N_STRIPS, CELLS, cellUV, BLADE, BLADE_SPECIES } from './atlas_paint.js';
export { CELLS, cellUV, BLADE, BLADE_SPECIES };

function viaWorkers() {
  return new Promise((resolve) => {
    const results = new Array(N_STRIPS).fill(null);
    let left = N_STRIPS, workers = [];
    const finish = () => { for (const w of workers) w.terminate(); resolve(results); };
    const local = (s, why) => {
      console.warn('[trees] atlas strip ' + s + ' painted on main thread:', why);
      try { results[s] = paintStrip(s, (w, h) => new OffscreenCanvas(w, h)); } catch (e) { console.error('[trees] atlas strip failed', e); }
      if (--left === 0) finish();
    };
    try {
      for (let s = 0; s < N_STRIPS; s++) {
        const w = new Worker(new URL('./atlas_worker.js', import.meta.url), { type: 'module' });
        workers.push(w);
        let done = false;
        w.onmessage = (e) => {
          if (done) return; done = true;
          if (e.data.error) { local(s, e.data.error); return; }
          results[s] = e.data.out;
          if (--left === 0) finish();
        };
        w.onerror = (ev) => { ev.preventDefault?.(); if (done) return; done = true; local(s, ev.message || 'worker error'); };
        w.postMessage({ strips: [s] });
      }
    } catch (e) {
      for (const w of workers) w.terminate(); workers = [];
      left = N_STRIPS;
      for (let s = 0; s < N_STRIPS; s++) local(s, e.message);
    }
  });
}

export async function buildLeafAtlas() {
  const t0 = performance.now();
  const meta = await fetchJSON('./baked/trees/leaf_meta.json');
  if (meta) {
    const [color, normal] = await Promise.all([
      loadWebPTexture('./baked/trees/leaf_color.webp', { srgb: true, anisotropy: 8, flipY: false }),
      loadWebPTexture('./baked/trees/leaf_normal.webp', { srgb: false, anisotropy: 8, flipY: false }),
    ]);
    color.name = 'trees_leafAtlas'; normal.name = 'trees_leafNormal';
    console.log(`[trees] loaded pre-baked ${meta.w}x${meta.h} leaf atlas in ${Math.round(performance.now() - t0)} ms`);
    return { color, normal, coverage: meta.coverage, ms: performance.now() - t0, workerMs: [0], paintMs: [0], cellMs: {} };
  }
  const results = await viaWorkers();
  const nLevels = Math.min(...results.map((r) => r.levels.length));
  const colorMips = [], normalMips = [];
  for (let k = 0; k < nLevels; k++) {
    const w = ATLAS_SIZE >> k, sh = STRIP_H >> k, h = sh * N_STRIPS;
    const c = new Uint8Array(w * h * 4), n = new Uint8Array(w * h * 4);
    for (const r of results) { const L = r.levels[k]; c.set(L.color, r.strip * sh * w * 4); n.set(L.normal, r.strip * sh * w * 4); }
    colorMips.push({ data: c, width: w, height: h }); normalMips.push({ data: n, width: w, height: h });
  }
  const mk = (mips, srgb, name) => {
    const t = new THREE.DataTexture(mips[0].data, mips[0].width, mips[0].height, THREE.RGBAFormat, THREE.UnsignedByteType);
    t.mipmaps = mips; t.generateMipmaps = false;
    t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter;
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.anisotropy = 8; t.flipY = false; t.needsUpdate = true; t.name = name;
    return t;
  };
  const coverage = {};
  for (const r of results) Object.assign(coverage, r.coverage);
  return {
    color: mk(colorMips, true, 'trees_leafAtlas'), normal: mk(normalMips, false, 'trees_leafNormal'), coverage,
    ms: performance.now() - t0, workerMs: results.map((r) => r.ms), paintMs: results.map((r) => r.paintMs), cellMs: Object.assign({}, ...results.map((r) => r.cellMs || {})),
    /** debug: level-0 image as a canvas */
    debugCanvas(which = 'color') {
      const cv = document.createElement('canvas'); cv.width = cv.height = ATLAS_SIZE;
      const g = cv.getContext('2d'); const src = which === 'color' ? colorMips[0].data : normalMips[0].data;
      const img = new ImageData(new Uint8ClampedArray(src.buffer.slice(0)), ATLAS_SIZE, ATLAS_SIZE); g.putImageData(img, 0, 0);
      return cv;
    },
  };
}

/**
 * r3b: single-leaf blade atlas for true leaf geometry (one worker; main-thread fallback).
 * Returns { color, normal (DataTextures), cells: { key: [cell x4 variants] }, twig: cell, W, H, ms }
 * cell: { idx, x0, y0, ox, oy, Lpx, hw:[4] } (px) -> uv origin / scale for the instance attributes.
 */
export async function buildBladeAtlas() {
  const t0 = performance.now();
  const meta = await fetchJSON('./baked/trees/leaf_meta.json');
  if (meta?.blade) {
    const b = meta.blade;
    const [color, normal] = await Promise.all([
      loadWebPTexture('./baked/trees/blade_color.webp', { srgb: true, anisotropy: 8, flipY: false }),
      loadWebPTexture('./baked/trees/blade_normal.webp', { srgb: false, anisotropy: 8, flipY: false }),
    ]);
    color.name = 'trees_bladeAtlas'; normal.name = 'trees_bladeNormal';
    return { color, normal, cells: b.cells, twig: b.twig, W: b.W, H: b.H, ms: performance.now() - t0, paintMs: 0 };
  }
  return new Promise((resolve) => {
    let done = false, w = null;
    const finish = (out) => {
      if (done) return; done = true; if (w) w.terminate();
      if (!out) { resolve(null); return; }
      const mk = (which, srgb, name) => {
        const mips = out.levels.map((L) => ({ data: L[which], width: L.w, height: L.h }));
        const t = new THREE.DataTexture(mips[0].data, mips[0].width, mips[0].height, THREE.RGBAFormat, THREE.UnsignedByteType);
        t.mipmaps = mips; t.generateMipmaps = false;
        t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter;
        t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
        t.anisotropy = 8; t.flipY = false; t.needsUpdate = true; t.name = name;
        return t;
      };
      const cells = {}; let twig = null;
      for (const c of out.cells) { if (c.twig) twig = c; else (cells[c.key] || (cells[c.key] = []))[c.variant] = c; }
      resolve({ color: mk('color', true, 'trees_bladeAtlas'), normal: mk('normal', false, 'trees_bladeNormal'), cells, twig, W: out.W, H: out.H, ms: performance.now() - t0, paintMs: out.ms });
    };
    const local = (why) => {
      console.warn('[trees] blade atlas painted on main thread:', why);
      try { finish(paintBlades((a, b) => new OffscreenCanvas(a, b))); } catch (e) { console.error('[trees] blade atlas failed', e); finish(null); }
    };
    try {
      w = new Worker(new URL('./atlas_worker.js', import.meta.url), { type: 'module' });
      w.onmessage = (e) => { if (e.data.error) { w.terminate(); w = null; local(e.data.error); } else finish(e.data.out); };
      w.onerror = (ev) => { ev.preventDefault?.(); if (w) { w.terminate(); w = null; } local(ev.message || 'worker error'); };
      w.postMessage({ blades: true });
    } catch (e) { local(e.message); }
  });
}
