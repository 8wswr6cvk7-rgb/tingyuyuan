// Bamboo, banana, shrubs, groundcover, moss, vines, aquatic plants  (花木竹石)
// Built in the LATE phase so placement can read the rain-occlusion height map (rock tops, eaves, walls)
// and avoid sprouting through rocks/buildings that other modules placed.
import { rng, hashString, distToPolyline } from '../core/util.js';
import * as THREE from 'three';
import { Occ } from './plants/lib.js';
import { installWetUpdater, prepMesh, PL_LOD } from './plants/mat.js';
import { atlasTimes } from './plants/tex.js';
import { buildBamboo } from './plants/bamboo.js';
import { buildBanana } from './plants/banana.js';
import { buildShrubs } from './plants/shrubs.js';
import { buildGround } from './plants/ground.js';
import { buildAquatic } from './plants/aquatic.js';
import { buildVines } from './plants/vines.js';
// r7 s3 contact (M5 p1, ?ctpocket, DEFAULT OFF): 麦冬 / 吉祥草 tufts rooted in the soil pockets between stacked stones
import { POCKET_ON } from './contact/pockets.js';
import { buildPocketTufts } from './contact/pocketplants.js';
import { freeAfterUpload } from '../core/baked.js';

export const meta = { name: 'plants', label: '花木竹石', order: 40, phase: 'late' };

export async function build(ctx, root) {
  const { layout } = ctx;
  const t0 = performance.now();
  // r5 (CONTRACT 11.9): give the main thread back between heavy steps (the build was one 3.8-4.5 s task)
  const yld = () => (typeof ctx.yield === 'function' ? ctx.yield() : Promise.resolve());
  const occ = ctx.rainOcc;
  // cached soil-height grid (0.25 m, bilinear) — layout.groundHeight is too slow for tens of thousands of queries
  const G = layout.GARDEN, HS = 0.25, HW = Math.ceil((G.maxX - G.minX + 4) / HS) + 2, HH = Math.ceil((G.maxZ - G.minZ + 4) / HS) + 2;
  const gx0 = G.minX - 2, gz0 = G.minZ - 2;
  const hGrid = new Float32Array(HW * HH);
  for (let j = 0; j < HH; j++) for (let i = 0; i < HW; i++) hGrid[j * HW + i] = layout.groundHeight(gx0 + i * HS, gz0 + j * HS);
  const gLayout = (x, z) => {
    const fx = Math.min(Math.max((x - gx0) / HS, 0), HW - 1.001), fz = Math.min(Math.max((z - gz0) / HS, 0), HH - 1.001);
    const i = Math.floor(fx), j = Math.floor(fz), u = fx - i, v = fz - j, k = j * HW + i;
    return (hGrid[k] * (1 - u) + hGrid[k + 1] * u) * (1 - v) + (hGrid[k + HW] * (1 - u) + hGrid[k + HW + 1] * u) * v;
  };
  // The terrain module displaces its surface (hill relief, banks) away from layout.groundHeight, and the rockery
  // does not (yet) tag its stones `terrainFeature`: render our own top-down height maps of the terrain root and of
  // the rockery root (one tiny ortho pass each), so plants sit on the real surface and rocks are told from soil.
  await yld();
  const HM = await renderHeightMaps(ctx, ['terrain'], ['rockery'], /^(stoneTable|featurePlinth|featureCurb|featurePebbles|planterSoil)$/, yld);
  await yld();
  const gFast = HM.terrain ? (x, z) => { const h = HM.sample(HM.terrain, x, z); return h > -50 ? h : gLayout(x, z); } : gLayout;
  const S = {
    gFast,
    rand: (name) => rng(hashString('plants:' + name)),
    occ: new Occ(0.8),
    canopy: [],
    stats: { ms: {} },
    /** soil surface height: the rendered terrain surface (falls back to the layout ground). */
    ground(x, z) {
      const g = gFast(x, z);
      if (HM.terrain || !occ) return g;
      const h = occ.heightAt(x, z);
      return h > -50 && Math.abs(h - g) < 0.2 ? Math.min(h, g + 0.08) : g;
    },
    clear(x, z, r = 0, opts = {}) { return layout.isClear(x, z, r, opts) && !S.dressed(x, z, r) && !S.nearLantern(x, z, r); },
    /** r5: a terrain stone lantern (ctx.registry.stoneLanterns) within r (+10 cm)? */
    nearLantern(x, z, r = 0) { for (const l of ctx.registry?.stoneLanterns || []) if (Math.hypot(x - l.x, z - l.z) < (l.r || 0.3) + r + 0.1) return true; return false; },
    /** dressed stone (table, stools, plinth, curb, pebble ring) within r (+3 cm) of (x,z)? never plant on / through it */
    dressed(x, z, r = 0) {
      if (!HM.dressed) return false;
      const e = r + 0.03;
      for (const [dx, dz] of [[0, 0], [e, 0], [-e, 0], [0, e], [0, -e], [e * 0.7, e * 0.7], [-e * 0.7, e * 0.7], [e * 0.7, -e * 0.7], [-e * 0.7, -e * 0.7]]) {
        const h = HM.sampleMax(HM.dressed, x + dx, z + dz);
        if (h > -50 && h > gFast(x + dx, z + dz) + 0.025) return true;
      }
      return false;
    },
    /** rockery planter soil surface (花台) at (x,z), or -100 */
    planterSoilAt(x, z) { return HM.planter ? HM.sampleMax(HM.planter, x, z) : -100; },
    /** nothing solid (rock, wall, roof) above the soil at (x,z)? */
    soilFree(x, z, tol = 0.1) {
      if (!occ) return true;
      const h = occ.heightAt(x, z);
      if (h < -50) return true;
      return h < gFast(x, z) + 0.1 + tol;
    },
    /** height of a solid surface (rock top) above the soil, 0 if none. */
    rockAbove(x, z) {
      if (!occ) return 0;
      const h = occ.heightAt(x, z); if (h < -50) return 0;
      return Math.max(0, h - gFast(x, z));
    },
    hasOcc: !!occ,
    ctxLayout: layout,
    heightAt: occ ? (x, z) => occ.heightAt(x, z) : null,
    /** rocks-only height map (objects tagged terrainFeature); falls back to the full map minus structures */
    rockHeightAt: null,
    /** height of a ROCK surface above the soil (0 if none) — ignores roofs, walls, eaves */
    rockTop(x, z) { const h = S.rockHeightAt ? S.rockHeightAt(x, z) : -100; return h < -50 ? 0 : Math.max(0, h - gFast(x, z)); },
    /** first-person blockers (bamboo culms, banana pseudostems, wisteria trunk) */
    blockers: [],
    /** deferred merged meshes: { name, geo (Geo), mat, opts (prepMesh) } — built after every builder ran */
    bakes: [],
    /** leaf-tip drip sources [x,y,z] (banana / lotus) -> ctx.addDripPoints */
    drips: { banana: [], lotus: [] },
    /** inside a building / roof / wall / bridge envelope (eaves included)? — the height map can't tell roofs from rocks */
    structure(x, z) {
      const H = layout.HALL, hx = H.center[0], hz = H.center[1];
      if (x > hx + H.platform.minXr - 0.9 && x < hx + H.platform.maxXr + 0.9 && z > hz - H.eave.edgeZ - 0.4 && z < hz + H.eave.edgeZ + 0.4) return true;
      if (distToPolyline(x, z, layout.CORRIDOR.path) < layout.CORRIDOR.width / 2 + 1.15) return true;
      for (const R of [layout.WATER_PAVILION, layout.WALL_PAVILION]) if (x > R.minX - 1.3 && x < R.maxX + 1.3 && z > R.minZ - 1.3 && z < R.maxZ + 1.3) return true;
      const P = layout.PAVILION; if (Math.hypot(x - P.center[0], z - P.center[1]) < P.columnRadius + 1.7) return true;
      const G = layout.GARDEN; if (x < G.minX + 0.75 || x > G.maxX - 0.75 || z < G.minZ + 0.75 || z > G.maxZ - 0.75) return true;
      if (distToPolyline(x, z, layout.WALLS.inner.path) < 0.75) return true;
      for (const b of Object.values(layout.BRIDGES)) if (distToPolyline(x, z, b.path) < b.width / 2 + 0.35) return true;
      return false;
    },
    /** camera standpoints of named views: keep tall plants off them */
    standpoints: [...Object.values(layout.POIS), ...Object.values(layout.SHOT_VIEWS)].filter((v) => v.pos[1] < 8).map((v) => [v.pos[0], v.pos[2]]),
  };
  if (HM.rock) {
    S.rocksChannel = 'own';
    S.rockHeightAt = (x, z) => HM.sampleMax(HM.rock, x, z);
  } else if (occ) {
    // rocks-only channel if the rockery tags its stones `terrainFeature`, else the full height map with
    // buildings / walls / bridges / pavilions masked out (S.structure) and low paving ignored
    const R = layout.ROCKS, probes = [R.featureStone.pos, ...R.inletRocks, ...R.accentGroups, ...R.stoneShoots, ...R.planters.map((p) => p.pos)];
    const rocksValid = !!occ.rockHeightAt && probes.some(([x, z]) => occ.rockHeightAt(x, z) > -50);
    S.rocksChannel = rocksValid;
    S.rockHeightAt = rocksValid ? (x, z) => occ.rockHeightAt(x, z) : (x, z) => {
      if (S.structure(x, z)) return -100;
      const h = occ.heightAt(x, z); if (h < -50) return -100;
      const d = h - gFast(x, z);
      return d > 0.1 && d < 6 ? h : -100;
    };
  }
  installWetUpdater(ctx);
  // fix2 (H1 perf): per-leaf LOD of the true-leaf bakes (mat.js PL_LOD): main camera + metres per pixel, once per frame.
  // A/B: ?plThin=0 (off), ?plP0=px (default 6), ?plFmin=0.3. The tracer flattens the raw CPU leaves (no LOD there).
  {
    const L = PL_LOD.plLod.value, prm = ctx.params;
    if (prm.get('plThin') === '0') L.w = 0;
    if (ctx.quality?.id === 'low') { L.y = 14; L.z = 0.2; } else if (ctx.quality?.id === 'medium') { L.y = 10; L.z = 0.25; }
    if (prm.has('plP0') && Number.isFinite(+prm.get('plP0'))) L.y = +prm.get('plP0');
    if (prm.has('plFmin') && Number.isFinite(+prm.get('plFmin'))) L.z = +prm.get('plFmin');
    const baseP0 = L.y;
    const db = new THREE.Vector2();
    const upd = () => {
      const cam = ctx.camera; PL_LOD.plCam.value.copy(cam.position);
      ctx.renderer.getDrawingBufferSize(db);
      const p5 = cam.projectionMatrix.elements[5];
      if (p5 > 0 && db.y > 0) L.x = 2 / (p5 * db.y);
      if (ctx.quality?.zeroLossOpt) L.y = baseP0 / Math.max(0.6, ctx.lodScale || 1);
    };
    upd(); ctx.onUpdate(upd);
    if (ctx.registry) ctx.registry.plantsLod = PL_LOD;   // in-page A/B (probe: plLod.value.w = 0)
  }
  const time = async (name, fn) => {
    const s = performance.now();
    try { await fn(); } catch (e) { console.error(`[plants] ${name} failed`, e); }
    S.stats.ms[name] = Math.round(performance.now() - s);
    await yld();
  };
  S.yield = yld;
  await time('bamboo', () => buildBamboo(ctx, root, S));
  await time('banana', () => buildBanana(ctx, root, S));
  await time('shrubs', () => buildShrubs(ctx, root, S));
  await time('ground', () => buildGround(ctx, root, S));
  if (POCKET_ON) await time('ctpocket', () => buildPocketTufts(ctx, root, S));   // r7 s3 contact p1 (needs the ground atlas / material)
  await time('aquatic', () => buildAquatic(ctx, root, S));
  await time('vines', () => buildVines(ctx, root, S));

  // merged ("baked") meshes: one draw call per material, per-plant wind phase in the geometry
  let bk = 0;
  for (const b of S.bakes) {
    if (!b.geo.count) continue;
    const m = new THREE.Mesh(b.geo.build(), b.mat); m.name = b.name;
    const leanNoRefl = !!ctx.quality?.pondReflLean && !/bamboo|lotus/i.test(b.name || '');
    prepMesh(ctx, m, leanNoRefl ? { ...(b.opts || {}), reflect: false } : (b.opts || {}));
    if (ctx.quality?.zeroLossOpt) freeAfterUpload(m.geometry);
    root.add(m);
    if (b.onMesh) b.onMesh(m);     // r6: e.g. the lotus day / night flower heads (visibility switched by env.day)
    if (++bk % 3 === 0) await yld();
  }
  // drip sources for the weather module (雨打芭蕉): leaf tips / rims
  if (ctx.addDripPoints) {
    if (S.drips.banana.length) ctx.addDripPoints(S.drips.banana, { rate: 1.6, source: 'plants:banana' });
    if (S.drips.lotus.length) ctx.addDripPoints(S.drips.lotus, { rate: 0.8, source: 'plants:lotus' });
  }
  S.stats.drips = { banana: S.drips.banana.length, lotus: S.drips.lotus.length };
  // first-person collision: cheap cylinders (collision is baked after all modules, late ones included)
  for (const [x, z, rad, y0, y1] of S.blockers) ctx.collision.addCylinder(x, z, rad, y0, y1);
  S.stats.blockers = S.blockers.length;
  S.stats.ms.total = Math.round(performance.now() - t0);
  // geometry budget breakdown (triangles x instances, per mesh-name group)
  const tris = {}; let meshes = 0;
  root.traverse((o) => {
    if (!o.isMesh) return; meshes++;
    const g = o.geometry, n = (g.index ? g.index.count : g.attributes.position.count) / 3 * (o.isInstancedMesh ? o.count : 1);
    const k = o.name.replace(/\d+$/, ''); tris[k] = (tris[k] || 0) + Math.round(n);
  });
  S.stats.meshes = meshes; S.stats.tris = tris; S.stats.trisTotal = Object.values(tris).reduce((a, b) => a + b, 0);
  S.stats.atlas = atlasTimes;
  console.log('[plants] built', JSON.stringify(S.stats));
  if (ctx.params.get('plantsAtlas')) showAtlas(ctx, S, ctx.params.get('plantsAtlas'));
}

/**
 * Top-down height maps (world Y of the highest surface) of named module roots, 5 cm/px over the garden.
 * Returns { terrain, rock, sample(map,x,z) bilinear, sampleMax(map,x,z) nearest-max } (map = null if root missing).
 */
async function renderHeightMaps(ctx, terrainNames, rockNames, dressedRe, yld = async () => {}) {
  const { renderer, scene, layout } = ctx;
  const G = layout.GARDEN, minX = G.minX - 2, minZ = G.minZ - 2, sizeX = G.maxX - G.minX + 4, sizeZ = G.maxZ - G.minZ + 4;
  const PX = ctx.quality?.plantHmPx ?? 0.05, W = Math.round(sizeX / PX), H = Math.round(sizeZ / PX);
  const mat = new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    vertexShader: 'varying float vY; void main(){ vec4 p = vec4(position,1.0);\n#ifdef USE_INSTANCING\n p = instanceMatrix * p;\n#endif\n vec4 wp = modelMatrix * p; vY = wp.y; gl_Position = projectionMatrix * viewMatrix * wp; }',
    fragmentShader: 'varying float vY; void main(){ gl_FragColor = vec4(vY + 100.0, 0.0, 0.0, 1.0); }',
  });
  const cam = new THREE.OrthographicCamera(-sizeX / 2, sizeX / 2, sizeZ / 2, -sizeZ / 2, 0.1, 60);
  cam.position.set(minX + sizeX / 2, 50, minZ + sizeZ / 2); cam.up.set(0, 0, -1); cam.lookAt(minX + sizeX / 2, 0, minZ + sizeZ / 2);
  cam.updateMatrixWorld(); cam.updateProjectionMatrix();
  const rt = new THREE.WebGLRenderTarget(W, H, { type: THREE.FloatType, format: THREE.RGBAFormat, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: true, generateMipmaps: false });
  const buf = new Float32Array(W * H * 4);
  const byName = (names) => names.map((n) => scene.children.find((c) => c.name === n)).filter(Boolean);
  const pass = (roots) => {
    if (!roots.length) return null;
    const tmp = new THREE.Scene(); tmp.overrideMaterial = mat;
    const parents = roots.map((r) => r.parent);
    roots.forEach((r) => tmp.add(r));
    const pc = renderer.getClearColor(new THREE.Color()), pa = renderer.getClearAlpha(), prt = renderer.getRenderTarget();
    try {
      renderer.setClearColor(0x000000, 1); renderer.setRenderTarget(rt); renderer.clear(); renderer.render(tmp, cam);
      renderer.readRenderTargetPixels(rt, 0, 0, W, H, buf);
    } finally {
      renderer.setRenderTarget(prt); renderer.setClearColor(pc, pa);
      roots.forEach((r, i) => parents[i].add(r));
    }
    const out = new Float32Array(W * H); for (let i = 0; i < W * H; i++) out[i] = buf[i * 4] - 100;
    return out;
  };
  const terrain = pass(byName(terrainNames)); await yld();
  const rock = pass(byName(rockNames)); await yld();
  // dressed stone (r3): tables / stools / plinths / curbs and the planter soil, each in its own map
  const pick = (re) => { const out = []; for (const R of byName(rockNames)) R.traverse((o) => { if (o.isMesh && re.test(o.name)) out.push(o); }); return out; };
  const dressed = dressedRe ? pass(pick(new RegExp(dressedRe.source.replace('|planterSoil', '')))) : null;
  await yld();
  const planter = dressedRe ? pass(pick(/^planterSoil$/)) : null;
  rt.dispose(); mat.dispose();
  // texel (u,v): u = (x-minX)/sizeX, v = 1 - (z-minZ)/sizeZ (camera up = -z)
  const sample = (m, x, z) => {
    const fx = (x - minX) / PX - 0.5, fy = (1 - (z - minZ) / sizeZ) * H - 0.5;
    if (fx < 0 || fy < 0 || fx > W - 1.001 || fy > H - 1.001) return -100;
    const i = Math.floor(fx), j = Math.floor(fy), u = fx - i, v = fy - j, k = j * W + i;
    const a = m[k], b = m[k + 1], c = m[k + W], d = m[k + W + 1];
    if (a < -50 || b < -50 || c < -50 || d < -50) return Math.max(a, b, c, d);
    return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v;
  };
  const sampleMax = (m, x, z) => {
    const fx = Math.floor((x - minX) / PX), fy = Math.floor((1 - (z - minZ) / sizeZ) * H);
    if (fx < 0 || fy < 0 || fx >= W || fy >= H) return -100;
    return m[fy * W + fx];
  };
  return { terrain, rock, dressed, planter, sample, sampleMax };
}

function showAtlas(ctx, S, which) {
  const A = { bamboo: S.bamboo?.atlas }[which] || S.atlases?.[which];
  if (!A || !A.canvas) return;
  const d = document.createElement('div');
  d.style.cssText = 'position:fixed;inset:0;z-index:99999;background:#7a7d78;display:flex;align-items:center;justify-content:center';
  const c = A.canvas; c.style.cssText = 'max-width:100%;max-height:100%;image-rendering:auto';
  d.appendChild(c); document.body.appendChild(d);
}
