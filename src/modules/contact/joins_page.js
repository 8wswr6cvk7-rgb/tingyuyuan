// ROCK-TO-ROCK JOINS on the page (?ctjoin; design shots/r7/s3/ground/step3/rockjoin_design.md). rockery.js calls
// startRockJoins() once the stones exist. The heavy bake (closest points over ~3.4 M vertices, ~18 s) runs in joinworker.js; the
// main thread only copies the inputs and applies the results in small steps (each step's ms in the '[contact] joins' line):
//   - the per-vertex data texture (rock material uniform uRkJoin: a uniform swap, the program was compiled with CT_JOIN already)
//   - aJoinBase on every library HI geometry (per instance, repacked by rockery.js updateLOD) and aJoin on the compounds
//   - the cluster tint: instance colours of joined stones pulled 35 % toward their cluster's mean (inside the approved range)
//   - the debris caught in the joints: soil crumbs (ground-coloured soil kind) and wedged spalls, instanced on the rock material
import * as THREE from 'three';
import { CJ, CJ_UNIFORMS } from '../rockery/material.js';
import { microPatchTemplates } from './micro.js';
import { JOIN_TEX_W } from './joins.js';

export async function startRockJoins(ctx, A) {
  if (!CJ) return null;
  const { lodSets, geo, geoLo, res, compounds, mats } = A, yieldNow = A.yieldNow || (() => new Promise((r) => setTimeout(r, 0)));
  const steps = [], timed = async (name, fn) => { const t0 = performance.now(); const v = await fn(); steps.push([name, Math.round(performance.now() - t0)]); await yieldNow(); return v; };
  const T0 = performance.now();
  // ---- inputs (copies: the worker gets them transferred)
  const lib = {}, inst = [], where = [], tr = [];
  await timed('lib', () => {
    for (const S of lodSets) {
      const id = S.hi.name.slice(5), g = S.hi.geometry;
      if (!lib[id]) { lib[id] = { pos: g.attributes.position.array.slice(), normal: g.attributes.normal.array.slice(), index: g.index.array.slice() }; tr.push(lib[id].pos.buffer, lib[id].normal.buffer, lib[id].index.buffer); }
      for (let k = 0; k < S.n; k++) { inst.push({ id, m: S.M.slice(k * 16, k * 16 + 16) }); where.push([S, k]); }
    }
  });
  const comps = [];
  for (const C of compounds) {
    await timed('comp ' + C.key, () => {
      const g = geo[C.key], gl = geoLo[C.key], r = res[C.key];
      const o = { key: C.key, pos: g.attributes.position.array.slice(), normal: g.attributes.normal.array.slice(), index: g.index.array.slice(), join: r?.join ? r.join.slice() : null,
        lo: gl && gl !== g && r?.lo?.join ? { pos: gl.attributes.position.array.slice(), join: r.lo.join.slice() } : null };
      tr.push(o.pos.buffer, o.normal.buffer, o.index.buffer); if (o.join) tr.push(o.join.buffer); if (o.lo) tr.push(o.lo.pos.buffer, o.lo.join.buffer);
      comps.push(o);
    });
  }
  // ---- the bake in the worker
  const out = await new Promise((resolve, reject) => {
    const w = new Worker(new URL('./joinworker.js', import.meta.url), { type: 'module' });
    w.onmessage = (e) => { w.terminate(); if (e.data.error) reject(new Error(e.data.error)); else resolve(e.data.out); };
    w.onerror = (e) => { w.terminate(); reject(e.error || new Error(e.message)); };
    const t0 = performance.now();
    w.postMessage({ lib, inst, comps, waterY: ctx.layout.WATER_Y }, tr);
    steps.push(['post', Math.round(performance.now() - t0)]);
  });
  const tWorker = Math.round(performance.now() - T0);
  // ---- apply
  await timed('texture', () => {
    const t = new THREE.DataTexture(out.tex, JOIN_TEX_W, out.rows, THREE.RGBAFormat, THREE.UnsignedByteType);
    t.minFilter = t.magFilter = THREE.NearestFilter; t.generateMipmaps = false; t.flipY = false; t.needsUpdate = true; t.name = 'ctJoinData';
    CJ_UNIFORMS.uRkJoin.value = t;
  });
  await timed('instances', () => {
    const per = new Map();
    for (let i = 0; i < inst.length; i++) { const [S, k] = where[i]; if (!per.has(S)) per.set(S, new Float32Array(S.n)); per.get(S)[k] = out.base[i] >= 0 ? out.base[i] + 1 : 0; }
    for (const [S, jb] of per) {
      const attr = new THREE.InstancedBufferAttribute(new Float32Array(S.n), 1);
      let nh = 0; for (let k = 0; k < S.n; k++) if (S.near[k]) attr.array[nh++] = jb[k];   // the current hi packing (rockery.js updateLOD keeps it)
      S.hi.geometry.setAttribute('aJoinBase', attr); S.jb = jb; S.jbA = attr;
    }
  });
  await timed('tint', () => {
    // cluster tint: SUBTLE (35 % toward the cluster mean of instance colours that already lie in the approved per-stone range)
    const sum = new Map();
    for (let i = 0; i < inst.length; i++) { const c = out.cluster[i]; if (c < 0) continue; const [S, k] = where[i]; let a = sum.get(c); if (!a) sum.set(c, (a = [0, 0, 0, 0])); a[0] += S.C[k * 3]; a[1] += S.C[k * 3 + 1]; a[2] += S.C[k * 3 + 2]; a[3]++; }
    const touched = new Set();
    for (let i = 0; i < inst.length; i++) { const c = out.cluster[i]; if (c < 0) continue; const [S, k] = where[i], a = sum.get(c); if (a[3] < 2) continue;
      for (let ch = 0; ch < 3; ch++) S.C[k * 3 + ch] += 0.35 * (a[ch] / a[3] - S.C[k * 3 + ch]); touched.add(S); }
    const col = new THREE.Color();
    for (const S of touched) {
      let nh = 0, nl = 0;
      for (let k = 0; k < S.n; k++) { col.fromArray(S.C, k * 3); if (S.near[k]) S.hi.setColorAt(nh++, col); else S.lo.setColorAt(nl++, col); }
      for (const im of [S.hi, S.lo]) if (im.instanceColor) im.instanceColor.needsUpdate = true;
    }
  });
  await timed('compounds', () => {
    for (const c of out.comps) {
      if (c.hi) geo[c.key].setAttribute('aJoin', new THREE.BufferAttribute(c.hi, 4, true));
      if (c.lo && geoLo[c.key] && geoLo[c.key] !== geo[c.key]) geoLo[c.key].setAttribute('aJoin', new THREE.BufferAttribute(c.lo, 4, true));
    }
  });
  let debris = null;
  await timed('debris', () => {
    let croot = ctx.scene.children.find((c) => c.name === 'contact');
    if (!croot) { croot = new THREE.Group(); croot.name = 'contact'; ctx.scene.add(croot); }
    const group = new THREE.Group(); group.name = 'contact_joins'; croot.add(group);
    ctx.tag?.(group, { noRainOcc: true });
    const T = microPatchTemplates(), m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), p = new THREE.Vector3(), s = new THREE.Vector3();
    const mk = (tpl, arr, name, colour, scl) => {
      const n = arr.length / 7; if (!n) return null;
      const g = tpl.clone(), im = new THREE.InstancedMesh(g, mats.taihu, n), cc = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) {
        const o = i * 7; p.set(arr[o], arr[o + 1], arr[o + 2]);
        if (scl) { e.set(0, arr[o + 6], 0); s.set(arr[o + 3], arr[o + 4], arr[o + 5]).multiplyScalar(scl); } else { e.set(arr[o + 4], arr[o + 5], arr[o + 6]); s.set(1, 0.6, 0.8).multiplyScalar(arr[o + 3] * 0.9); }
        q.setFromEuler(e); m4.compose(p, q, s); im.setMatrixAt(i, m4); colour(cc, i, arr[o] * 13.1 + arr[o + 2] * 7.7);
      }
      g.setAttribute('aCtCol', new THREE.InstancedBufferAttribute(cc, 3));
      im.instanceMatrix.needsUpdate = true; im.computeBoundingBox(); im.computeBoundingSphere(); im.name = name;
      ctx.tag?.(im, { noCastShadow: true, noPointShadow: true, noRainOcc: true });   // NOT pmGroundRest: they sit in the joints, not on the ground
      im.userData.pmNoJunction = true;   // parity: loose pieces never take the PT per-hit junction (mats.taihu carries pmJunction)
      group.add(im); return im;
    };
    const soilCol = (cc) => {};   // 0, 0, 0 = no piece colour: the soil kind takes the GROUND's own colour (material.js kind 10)
    const stoneCol = (cc, i, sd) => { const t = (Math.sin(sd) * 43758.5) % 1, v = 0.11 + 0.08 * Math.abs(t); cc[i * 3] = v * 0.98; cc[i * 3 + 1] = v; cc[i * 3 + 2] = v * 1.03; };
    debris = { soil: mk(T.clod[0], out.soil, 'contact_joinsoil', soilCol, 0.9), spall: mk(T.pebble[3], out.spall, 'contact_joinspall', stoneCol, 0) };
  });
  const verts = (im) => (im ? im.count * im.geometry.attributes.position.count : 0);
  const st = { ...out.stats, debrisVerts: verts(debris.soil) + verts(debris.spall), workerWallMs: tWorker, mainSteps: steps, mainMaxMs: Math.max(...steps.map((x) => x[1])) };
  ctx.registry.ctJoin = { stats: st, soil: out.soil, spall: out.spall, rows: out.rows };   // J3: parity reads the debris + data from here
  console.log('[contact] joins ' + JSON.stringify(st));
  // G9 (?ctgeo): the contact geometry waits for the seam points (rockery.js prepared the rings: ctx.registry.ctGeoIn)
  if (ctx.registry.ctGeoIn) import('./g9geo.js').then((G) => G.GEO_ON && G.buildContactGeo(ctx, { ...ctx.registry.ctGeoIn, seam: out.seam, mats, yieldNow }))
    .catch((err) => console.warn('[contact] g9 geometry failed', err));
  return st;
}
