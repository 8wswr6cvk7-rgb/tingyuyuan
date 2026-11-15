// photomode/puddles.js — r7 s3 W5 / W6a (r7_s3_water): real puddle mirrors in the traced photo.
//
// Stage 2 baked the rain puddles into the terrain tiles as wet ground (bake.js PM_BAKE_PUD: albedo x .6, roughness .16): on
// the bumpy 16 cm terrain mesh a roughness .16 lobe gives a brown satin film, never an image (g_stepping), and the court /
// apron pools of the stone paving (stone.js uPoolA / library mlPud) kept full paving specular: a pale silver sky sheet
// (g_pebbleCourt landing slab) and a warm smear instead of the lit windows at night (hallFront). RT draws planar mirrors.
//
// Here: the puddle masks the LIVE shaders already compute (terrain ground.js tPud; library mlPud of stone / mosaic paving, which
// carries the authored court pools) are rendered top-down (orthographic, float target: r = mask, g = window depth = height)
// over the ground footprint of the shot camera(s) within ?pmpuddlemax m, read back, contoured (marching squares at the 0.5
// iso line, linear crossings) and triangulated into FLAT water planes, one level per connected puddle (the highest ground
// inside it + 3 mm, ?pmpuddleq / ?pmpuddlelift: the tracer's ray-origin step is ~2.6 mm here; the live mask outline is the
// shoreline, as in RT). A truly flat plane mirrors ONE direction per pixel (stones, trunks, eaves,
// lit windows), not the cone of overcast sky a rough film over a bumpy mesh averages: this is how the white sheet is avoided.
// The planes carry a ShaderMaterial named 'pond-water-body', so materials.js classify gives them the existing 'water' kind
// (planar uv, tangents) with their OWN stand-in (registry cache key = source uuid); session.js finds that stand-in with
// reg.slot() and gives it the puddle look (water.js applyPtPuddles: rain-ring tile, roughness ?pmpuddler, transmission 1,
// no absorption over a few mm). The baked wet ground under the plane stays the muddy bottom. No M1 file is touched.
//
// Switches: ?pmpuddle=0 (restore: stage-2 baked puddles only; DEFAULT ON since 2026-11-11 10:41Z), ?pmpuddler=<roughness> (0.03),
// ?pmpuddlemax=<m> (camera radius, 15), ?pmpuddleres=<m> (mask texel, 0.025), ?pmpuddleiso=<k> (0.5), ?pmpuddleq=<q>
// (level quantile, 1), ?pmpuddlelift=<m> (0.003), ?pmpuddlev=<n> (vertex cap, 250000; taken out of the diet budget).
import * as THREE from 'three';
import { truncateAtLighting } from './capture.js';

const PUDDLE_DEFAULT = true;   // r7_s3_parity 2026-11-11 10:41Z: DEFAULT ON (planner 11-11: traced puddle planes + matint's wet floor + under-water specular scale). RESTORE: ?pmpuddle=0

export function puddleOpts(P) {
  const num = (k, d) => { if (!P || !P.has(k)) return d; const v = parseFloat(P.get(k)); return Number.isFinite(v) ? v : d; };
  return {
    on: P && P.has('pmpuddle') ? P.get('pmpuddle') !== '0' : PUDDLE_DEFAULT,
    rough: Math.min(0.3, Math.max(0.02, num('pmpuddler', 0.03))), nrm: Math.max(0, num('pmpuddlen', 0.6)),
    maxR: Math.max(2, num('pmpuddlemax', 15)),
    res: Math.min(0.1, Math.max(0.01, num('pmpuddleres', 0.025))),
    iso: Math.min(0.9, Math.max(0.1, num('pmpuddleiso', 0.5))),
    // level = the q-quantile of the ground heights inside the puddle + lift. The tracer steps ray origins by 1e-4 x (|p|max + 1)
    // (~2.6 mm at 25 m from the origin): a refracted ray must not start below the ground, so the water is >= lift deep
    // everywhere inside the live mask (q 1 = above the highest mask texel; the mask outline is the shoreline, like RT)
    q: Math.min(1, Math.max(0, num('pmpuddleq', 1))), lift: Math.min(0.02, Math.max(0, num('pmpuddlelift', 0.003))),
    maxV: Math.max(1000, num('pmpuddlev', 250000)),
    // ORM roughness of the baked wet-ground film (bake.js PM_BAKE_PUD_R) while the planes are on: the stage-2 satin film (.16) kept
    // its broad sky lobe UNDER the clear plane, so the puddle read as a pale film over a mirror (a2). 0 = keep the stage-2 value
    ground: Math.min(0.9, Math.max(0, num('pmpuddleground', 0.45))),
    maxCells: 4.2e6,
  };
}

// ------------------------------------------------------------------------------------------------ mask render
const maskCache = new Map();
/** clone of a live ground material that outputs (puddle mask, window depth) instead of lighting */
function maskMaterial(src) {
  let m = maskCache.get(src.uuid);
  if (m) return m;
  const ud = src.userData; src.userData = {};
  try { m = new src.constructor(); m.copy(src); } finally { src.userData = ud; }
  m.userData = ud;
  const obc = src.onBeforeCompile, ck = src.customProgramCacheKey;
  m.side = THREE.DoubleSide;
  m.onBeforeCompile = function (sh, r) {
    if (obc && obc !== THREE.Material.prototype.onBeforeCompile) obc.call(this, sh, r);
    const fs = sh.fragmentShader;
    const terms = [];
    if (/\bfloat\s+tPud\b/.test(fs)) terms.push('tPud');                         // terrain ground.js
    if (/\bfloat\s+mlPud\b/.test(fs) && /MLIB_PUDDLES/.test(fs)) terms.push('mlPud');   // library puddles (stone / mosaic paving)
    const k = terms.length ? terms.reduce((a, b) => `max( ${a}, ${b} )`) : '0.0';
    sh.fragmentShader = truncateAtLighting(fs, `\ngl_FragColor = vec4( clamp( ${k}, 0.0, 1.0 ), gl_FragCoord.z, ${terms.length ? '1.0' : '0.0'}, 1.0 );\n`);
  };
  m.customProgramCacheKey = function () { return (ck && ck !== THREE.Material.prototype.customProgramCacheKey ? ck.call(src) : '') + '|pmpudmask1'; };
  maskCache.set(src.uuid, m);
  return m;
}

/** ground footprint of the camera(s) within maxR: xz AABB of the frustum wedges (clamped) */
function footprint(cams, maxR) {
  const b = new THREE.Box2(); b.makeEmpty();
  const v = new THREE.Vector3(), o = new THREE.Vector3();
  for (const c of cams) {
    c.updateMatrixWorld(); c.updateProjectionMatrix?.();
    o.setFromMatrixPosition(c.matrixWorld);
    b.expandByPoint(new THREE.Vector2(o.x, o.z));
    for (let j = 0; j <= 4; j++) for (let i = 0; i <= 8; i++) {
      v.set(i / 4 - 1, j / 2 - 1, 0.5).unproject(c).sub(o);
      const h = Math.hypot(v.x, v.z);
      if (h < 1e-6) continue;
      b.expandByPoint(new THREE.Vector2(o.x + v.x / h * maxR, o.z + v.z / h * maxR));
    }
  }
  return b;
}

/** live ground meshes (root 'terrain', standard materials, opaque, triangles) */
function groundMeshes(ctx) {
  const root = ctx.scene.children.find((c) => c.name === 'terrain');
  const out = [];
  if (!root) return out;
  root.traverseVisible((o) => {
    if (!o.isMesh || o.isInstancedMesh || !o.geometry?.attributes?.position) return;
    const m = o.material;
    if (!m || Array.isArray(m) || !m.isMeshStandardMaterial || m.transparent || m.colorWrite === false || m.visible === false) return;
    out.push(o);
  });
  return out;
}

/**
 * Render the puddle mask over the footprint and read it back.
 * -> { nx, nz, x0, z0, res, mask Float32Array, y Float32Array (NaN = no ground) } or null
 */
function renderMask(ctx, cams, opt) {
  const r = ctx.renderer;
  const fp = footprint(cams, opt.maxR);
  if (fp.isEmpty()) return null;
  let res = opt.res;
  let nx = Math.ceil((fp.max.x - fp.min.x) / res), nz = Math.ceil((fp.max.y - fp.min.y) / res);
  while (nx * nz > opt.maxCells) { res *= 1.25; nx = Math.ceil((fp.max.x - fp.min.x) / res); nz = Math.ceil((fp.max.y - fp.min.y) / res); }
  const maxTex = Math.min(8192, r.capabilities.maxTextureSize || 8192);
  const meshes = groundMeshes(ctx);
  if (!meshes.length) return null;
  const scene = new THREE.Scene();
  const box = new THREE.Box3().makeEmpty();
  for (const m of meshes) {
    const p = new THREE.Mesh(m.geometry, maskMaterial(m.material));
    p.matrixAutoUpdate = false; p.matrix.copy(m.matrixWorld); p.matrixWorld.copy(m.matrixWorld); p.frustumCulled = false;
    scene.add(p);
    if (!m.geometry.boundingBox) m.geometry.computeBoundingBox();
    box.union(m.geometry.boundingBox.clone().applyMatrix4(m.matrixWorld));
  }
  const yTop = Math.min(box.max.y, 30) + 5, yBot = Math.max(box.min.y, -20) - 5, far = yTop - yBot;
  const mask = new Float32Array(nx * nz), Y = new Float32Array(nx * nz).fill(NaN);
  const rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.FloatType, format: THREE.RGBAFormat, depthBuffer: true, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
  const prevRT = r.getRenderTarget(), prevCol = r.getClearColor(new THREE.Color()), prevA = r.getClearAlpha();
  const prevTM = r.toneMapping, prevAuto = r.autoClear, prevShadow = r.shadowMap.enabled;
  r.toneMapping = THREE.NoToneMapping; r.autoClear = false; r.shadowMap.enabled = false;
  let renders = 0;
  try {
    // tiles of <= maxTex texels (one ortho camera each, looking down, screen up = -z like bake.js)
    for (let tz = 0; tz < nz; tz += maxTex) for (let tx = 0; tx < nx; tx += maxTex) {
      const w = Math.min(maxTex, nx - tx), h = Math.min(maxTex, nz - tz);
      const x0 = fp.min.x + tx * res, z0 = fp.min.y + tz * res, W = w * res, H = h * res;
      const cam = new THREE.OrthographicCamera(-W / 2, W / 2, H / 2, -H / 2, 0, far);
      cam.position.set(x0 + W / 2, yTop, z0 + H / 2); cam.up.set(0, 0, -1); cam.lookAt(x0 + W / 2, yBot, z0 + H / 2);
      cam.updateMatrixWorld(true); cam.updateProjectionMatrix();
      rt.setSize(w, h);
      r.setRenderTarget(rt); r.setClearColor(new THREE.Color(0, 1, 0), 0); r.clear(true, true, false);
      r.render(scene, cam); renders++;
      const px = new Float32Array(w * h * 4);
      r.readRenderTargetPixels(rt, 0, 0, w, h, px);
      // screen up = -z: row j (from the bottom) = z0 + H - (j + 0.5) res
      for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
        const s = (j * w + i) * 4;
        if (px[s + 3] < 0.5) continue;                          // nothing drawn (cleared alpha 0)
        const gz = tz + (h - 1 - j), gx = tx + i, k = gz * nx + gx;
        mask[k] = px[s + 2] > 0.5 ? px[s] : 0;
        Y[k] = yTop - px[s + 1] * far;
      }
    }
  } finally {
    r.setRenderTarget(prevRT); r.setClearColor(prevCol, prevA); r.toneMapping = prevTM; r.autoClear = prevAuto; r.shadowMap.enabled = prevShadow;
    rt.dispose();
  }
  return { nx, nz, x0: fp.min.x, z0: fp.min.y, res, mask, y: Y, renders, meshes: meshes.length };
}

// ------------------------------------------------------------------------------------------------ contour -> planes
/** marching squares over the CORNER grid (values at texel centres); per connected puddle one flat level */
function buildPlanes(M, opt, cams) {
  const { nx, nz, x0, z0, res, mask, y } = M, iso = opt.iso;
  const inside = (k) => mask[k] >= iso && !Number.isNaN(y[k]);
  // connected components of inside texels (8-connected)
  const lab = new Int32Array(nx * nz).fill(-1);
  const comps = [];
  const stack = [];
  for (let k0 = 0; k0 < nx * nz; k0++) {
    if (lab[k0] >= 0 || !inside(k0)) continue;
    const id = comps.length, hs = [];
    let i0 = nx, i1 = 0, j0 = nz, j1 = 0;
    lab[k0] = id; stack.push(k0);
    while (stack.length) {
      const k = stack.pop(); hs.push(y[k]);
      const i = k % nx, j = (k - i) / nx;
      if (i < i0) i0 = i; if (i > i1) i1 = i; if (j < j0) j0 = j; if (j > j1) j1 = j;
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
        const ii = i + di, jj = j + dj;
        if (ii < 0 || jj < 0 || ii >= nx || jj >= nz) continue;
        const kk = jj * nx + ii;
        if (lab[kk] < 0 && inside(kk)) { lab[kk] = id; stack.push(kk); }
      }
    }
    hs.sort((a, b) => a - b);
    comps.push({ n: hs.length, level: hs[Math.min(hs.length - 1, Math.floor(opt.q * (hs.length - 1)))] + opt.lift, lo: hs[0], hi: hs[hs.length - 1],
      box: new THREE.Box3(new THREE.Vector3(x0 + i0 * res, hs[0] - 0.01, z0 + j0 * res), new THREE.Vector3(x0 + (i1 + 1) * res, hs[hs.length - 1] + 0.01, z0 + (j1 + 1) * res)) });
  }
  // drop specks (< 3 texels) and puddles out of every camera's frustum
  const minN = 3;
  const fr = cams.map((c) => { const f = new THREE.Frustum(); f.setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(c.projectionMatrix, c.matrixWorldInverse)); return f; });
  const pos = [], idx = [];
  const vmap = new Map();
  const keep = comps.map((c) => c.n >= minN && fr.some((f) => f.intersectsBox(c.box)));
  // vertex at texel-centre corner (i, j) or on the edge between two corners (crossing), per component
  const vert = (key, x, z, id) => {
    const kk = key + ':' + id;
    let v = vmap.get(kk);
    if (v === undefined) { v = pos.length / 3; pos.push(x, comps[id].level, z); vmap.set(kk, v); }
    return v;
  };
  const cx = (i) => x0 + (i + 0.5) * res, cz = (j) => z0 + (j + 0.5) * res;
  const seen = new Uint8Array(comps.length);
  for (let j = 0; j < nz - 1; j++) for (let i = 0; i < nx - 1; i++) {
    const K = [j * nx + i, j * nx + i + 1, (j + 1) * nx + i + 1, (j + 1) * nx + i];   // a b c d (counter-clockwise in x, z)
    const V = K.map((k) => (Number.isNaN(y[k]) ? 0 : mask[k]));
    const In = V.map((v) => v >= iso);
    const nIn = In.filter(Boolean).length;
    if (!nIn) continue;
    let id = -1;
    for (let q = 0; q < 4; q++) if (In[q] && lab[K[q]] >= 0) { id = lab[K[q]]; break; }
    if (id < 0 || !keep[id]) continue;
    const C = [[i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]];
    const corner = (q) => vert('c' + K[q], cx(C[q][0]), cz(C[q][1]), id);
    const cross = (q) => {
      const q2 = (q + 1) % 4, t = (iso - V[q]) / (V[q2] - V[q] || 1e-6);
      const x = cx(C[q][0]) + (cx(C[q2][0]) - cx(C[q][0])) * t, z = cz(C[q][1]) + (cz(C[q2][1]) - cz(C[q][1])) * t;
      const a = Math.min(K[q], K[q2]), b = Math.max(K[q], K[q2]);
      return vert('e' + a + '_' + b, x, z, id);
    };
    const tri = (a, b, c) => idx.push(a, b, c);
    if (nIn === 4) { const a = corner(0), b = corner(1), c = corner(2), d = corner(3); tri(a, c, b); tri(a, d, c); seen[id] = 1; continue; }
    const saddle = nIn === 2 && In[0] === In[2];
    const poly = [];
    for (let q = 0; q < 4; q++) {
      if (In[q]) poly.push(corner(q));
      if (In[q] !== In[(q + 1) % 4]) poly.push(cross(q));
    }
    if (saddle && (V[0] + V[1] + V[2] + V[3]) / 4 < iso) {
      // two separate corners: (corner, its two crossings) each
      const q0 = In[0] ? 0 : 1, q1 = q0 + 2;
      tri(corner(q0), cross((q0 + 3) % 4), cross(q0)); tri(corner(q1), cross((q1 + 3) % 4), cross(q1));
    } else for (let t = 1; t + 1 < poly.length; t++) tri(poly[0], poly[t + 1], poly[t]);
    seen[id] = 1;
  }
  const nV = pos.length / 3;
  const stats = { comps: comps.length, kept: keep.filter(Boolean).length, verts: nV, tris: idx.length / 3,
    small: comps.filter((c) => c.n < minN).length, offView: comps.filter((c, i) => c.n >= minN && !keep[i]).length, maxN: comps.reduce((m, c) => Math.max(m, c.n), 0),
    maskGe: (() => { let n1 = 0, n2 = 0; for (let k = 0; k < nx * nz; k++) { if (mask[k] >= 0.1) n1++; if (mask[k] >= iso) n2++; } return [n1, n2]; })() };
  if (!idx.length) return { geometry: null, stats };
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
  const nrm = new Float32Array(nV * 3); for (let v = 0; v < nV; v++) nrm[v * 3 + 1] = 1;
  g.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(nV * 2), 2));
  g.setIndex(nV > 65535 ? new THREE.Uint32BufferAttribute(idx, 1) : new THREE.Uint16BufferAttribute(idx, 1));
  g.computeBoundingBox(); g.computeBoundingSphere();
  const lv = comps.filter((c, i) => keep[i] && seen[i]).map((c) => c.hi - c.lo);
  lv.sort((a, b) => a - b);
  stats.depthP50mm = lv.length ? +(lv[Math.floor(lv.length / 2)] * 1000).toFixed(1) : null;
  return { geometry: g, stats };
}

/**
 * Build the puddle planes for the shot camera(s). Returns { mesh, material, stats, attach(), remove(), dispose() } (attach() adds
 * the root 'pm_puddles' to the scene). Call before the diet: its vertex count comes out of the diet budget.
 */
export function buildPuddles(ctx, cams, opt) {
  const t0 = performance.now();
  const M = renderMask(ctx, cams, opt);
  if (!M) return { mesh: null, stats: { on: true, why: 'no footprint / ground' } };
  const t1 = performance.now();
  const { geometry, stats } = buildPlanes(M, opt, cams);
  const ms = { mask: Math.round(t1 - t0), build: Math.round(performance.now() - t1) };
  const base = { on: true, grid: [M.nx, M.nz], res: +M.res.toFixed(4), renders: M.renders, groundMeshes: M.meshes, ms };
  if (!geometry) return { mesh: null, stats: { ...base, ...stats } };
  if (stats.verts > opt.maxV) { geometry.dispose(); return { mesh: null, stats: { ...base, ...stats, why: 'over the vertex cap ?pmpuddlev' } }; }
  // a ShaderMaterial named like the pond body: classify -> the 'water' kind (own stand-in per source material)
  const material = new THREE.ShaderMaterial({ name: 'pond-water-body', vertexShader: 'void main(){ gl_Position = vec4( 0.0 ); }', fragmentShader: 'void main(){ gl_FragColor = vec4( 0.0 ); }' });
  material.userData.pmPuddle = true;
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'pm-puddles'; mesh.frustumCulled = false;
  const root = new THREE.Group(); root.name = 'pm_puddles'; root.add(mesh);
  return {
    mesh, material, stats: { ...base, ...stats },
    /** into the scene for collect / fillBuffers (after the diet: the diet must not see it) */
    attach() { ctx.scene.add(root); root.updateMatrixWorld(true); },
    remove() { ctx.scene.remove(root); },
    dispose() { ctx.scene.remove(root); geometry.dispose(); material.dispose(); },
  };
}
