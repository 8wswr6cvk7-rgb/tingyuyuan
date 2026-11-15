// photomode/gtarget.js — r7 s3 GROUND plan V2, step V1: the 2 x 2 m TARGET PATCH (r7_s3_parity, 2026-11-10).
// DEFAULT OFF: session.js loads this file through a dynamic import on ?gtarget pages only (nothing here runs on any other page).
//
// What it does at photo enter, between bake.setup() and prepareItems():
//   1 CONTACT.refine(rect, 1 cm) (contact: thin roots in the fillet) and terrainLayers.updateTrees() (matint: root ridges of the trunks)
//   2 HEIGHT CAPTURE of matint's own ground shader, one texel per grid vertex (bake.captureHeights): ground-only (the ground under
//     baked stones / paving too) + the plain capture (which cells are covered by something baked)
//   3 grounddisp.buildDisplaced: y = coarse + micro + meso + contact's soil fillet on a 5 mm grid, ramped to the coarse terrain over
//     the border strip -> bake.patch (convert.js clips the coarse ground against the rectangle and routes the patch triangles to
//     clone tiles, hit class 1: groundpt.js then runs without parallax / sun march, the clone has no baked normal map)
//   4 patch tiles (1024² layers of the small array, texArrays.extra): the FINAL ground height + matint's puddle mask (DataTexture) and
//     the top-down ground colour / ORM (bake.patchTiles); groundpt.js reads them at displaced hits (standing-water film) and at
//     rock / plinth / bark hits standing in the patch (contact's junction)
//   5 contact's microPatch pebbles / clods + matint's litter, composed on the displaced surface -> extra items for the tracer
//   6 reseat (convert.js fillBuffers): ground-resting instances (userData.pmGroundRest; plant instances rooted on the ground) move by the
//     displacement at their origin, draped meshes (userData.pmGroundDrape; merged plant meshes) by the slow displacement per vertex
//
// Switches (read on ?gtarget pages only):
//   ?gtarget=auto    the patch places itself: the near ground in front of the picture's camera (autoRect; ?gtdmax=4.5 m reach,
//                    ?gtamax=7 m2 area cap, growing with (near / ?gtanear=1.6 m)^2 up to ?gtagrow=2.25 x when the nearest ground is
//                    farther away; ?gtagrow=1 = fixed cap); no ground in reach -> no patch for that photo
//   ?gtnear=2,3      the group's range (automatic patch only): full strength while the nearest visible ground is within 2 m, none from
//                    3 m on (no patch, hook off), smooth in between (displacement amplitude + per-hit detail + junction); 0 = always full
//   ?gtarget=1 | <cx>,<cz>[,<size m>[,<yaw deg>[,<depth m>]]]   the patch (default -10.75, -1.9, 2 x 2 m, yaw 0 = the stepping stones of
//                    the client's frame 02, planner 11-10; pond bank 2.0,-3.5,6,0,2.4; hill summit tree junction 20.2,5.8,2)
//   ?gtborder=0.2    border ramp outside the nominal square (m)          ?gtsp=0.005   grid spacing (m)
//   ?gtdisp=0        ABLATION 'minus displacement': no displaced geometry (the coarse terrain stays, step-2 material path); pebbles sit
//                    on the coarse ground, the height tile holds the coarse ground
//   ?gtmicro= / ?gtmeso= / ?gtfillet=<k>   strength of the three height terms (default 1 each)
//   ?gtpebbles=0     ABLATION 'minus pebbles'          ?gtdensity=<k>   ?gtseed=<n>
//   ?gtjn=0          ABLATION 'minus junction' (no junction branch is compiled; one class off: groundpt's ?pmgjn=<class mask>)
//   ?gtreseat=0      debug: nothing is re-seated       ?gtplants=0      untagged plants are not re-seated (tagged instances still are)
import * as THREE from 'three';
import { dispGrid, buildDisplaced, clipOutside } from './grounddisp.js';
import { puddleOpts } from './puddles.js';

const TILE = 1024;          // the small array's layer size
const D2R = Math.PI / 180;

/**
 * ?gtarget=auto: the near ground the camera looks at, as a rectangle turned to the camera's heading. groundY(x, z) = the coarse terrain.
 * -> { cx, cz, size (across), sizeV (forward), yaw, auto: { hits, near, far, area } } or null when no ground is within reach.
 * dispGrid's axes: U = ( cos yaw, sin yaw ), V = ( - sin yaw, cos yaw ); V is the camera's horizontal forward here.
 */
export function autoRect(camera, groundY, o = {}) {
  const dMax = o.dMax ?? 4.5, aMax0 = o.aMax ?? 7, aNear = o.aNear ?? 1.6, aGrow = Math.max(1, o.aGrow ?? 2.25), minSide = o.minSide ?? 1.0, N = 12, wY = Number.isFinite(o.waterY) ? o.waterY + 0.02 : -Infinity;
  camera.updateMatrixWorld();
  const P0 = new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld);
  const fwd = new THREE.Vector3(0, 0, -1).transformDirection(camera.matrixWorld);
  let fx = fwd.x, fz = fwd.z, fl = Math.hypot(fx, fz);
  if (fl < 0.05) { const up = new THREE.Vector3(0, 1, 0).transformDirection(camera.matrixWorld); fx = up.x; fz = up.z; fl = Math.hypot(fx, fz); }   // looking straight down: the picture's 'up' is forward
  if (fl < 1e-4) return null;
  fx /= fl; fz /= fl;
  const rx = fz, rz = -fx, ray = new THREE.Vector3(), hits = [];
  for (let j = 0; j <= N; j++) for (let i = 0; i <= N; i++) {
    ray.set((i / N) * 2 - 1, (j / N) * 2 - 1, 0.5).unproject(camera).sub(P0).normalize();
    if (ray.y > -0.02) continue;   // not toward the ground
    let hit = -1;
    for (let t = 0.1; t <= dMax * 2; t += 0.03) {
      const g = groundY(P0.x + ray.x * t, P0.z + ray.z * t);
      if (Number.isFinite(g) && P0.y + ray.y * t <= g) { hit = g < wY ? -1 : t; break; }   // pond bed: the ray ends on the water, no ground hit
      if (P0.y + ray.y * t < wY - 3) break;
    }
    if (hit < 0) continue;
    const dx = ray.x * hit, dz = ray.z * hit;
    hits.push({ u: dx * rx + dz * rz, v: dx * fx + dz * fz });
  }
  if (hits.length < 6) return null;
  let v0 = Infinity, vFar = -Infinity;
  for (const h of hits) { if (h.v < v0) v0 = h.v; if (h.v > vFar) vFar = h.v; }
  if (v0 > dMax) return null;
  // the same piece of picture covers more ground when the nearest ground is farther away: the area cap grows with (near / aNear)^2,
  // up to aGrow x (near < aNear: the plain cap)
  const aMax = aMax0 * Math.min(aGrow, Math.max(1, (v0 / aNear) ** 2));
  let v1 = Math.min(vFar, v0 + dMax);   // depth from the nearest visible ground; the area cap below does the rest
  const span = (lim) => { let a = Infinity, b = -Infinity; for (const h of hits) if (h.v <= lim + 1e-6) { if (h.u < a) a = h.u; if (h.u > b) b = h.u; } return [a, b]; };
  let [ua, ub] = span(v1);
  for (let k = 0; k < 80 && (ub - ua) * (v1 - v0) > aMax && v1 - v0 > minSide + 0.05; k++) { v1 -= 0.05; [ua, ub] = span(v1); }
  let su = Math.max(minSide, ub - ua); const sv = Math.max(minSide, v1 - v0);
  let uc = (ua + ub) / 2; const vc = v0 + sv / 2;
  if (su * sv > aMax) { su = Math.max(minSide, aMax / sv); uc = 0; }   // very wide near field: keep the strip straight in front of the camera
  const r3 = (x) => +x.toFixed(3);
  return { cx: P0.x + uc * rx + vc * fx, cz: P0.z + uc * rz + vc * fz, size: su, sizeV: sv, yaw: Math.atan2(-fx, fz),
    auto: { hits: hits.length, near: r3(v0), far: r3(v0 + sv), across: r3(su), area: r3(su * sv), cap: r3(aMax) } };
}

/**
 * The strength of the whole ground group for a picture, from the distance of the nearest visible ground (planner 11-11: the displaced
 * group is the CLOSE-RANGE layer): 1 up to k0 m, 0 from k1 m on, smooth in between. ?gtnear=<k0>,<k1> (default 2,3); ?gtnear=0 = always 1.
 */
export function nearK(near, P = null) {
  const s = String(P?.get?.('gtnear') ?? '2,3');
  if (s === '0') return 1;
  const a = s.split(',').map(parseFloat), k0 = Number.isFinite(a[0]) ? a[0] : 2, k1 = Number.isFinite(a[1]) && a[1] > k0 ? a[1] : k0 + 1;
  if (!Number.isFinite(near)) return 0;
  const t = Math.min(1, Math.max(0, (near - k0) / (k1 - k0)));
  return 1 - t * t * (3 - 2 * t);
}

export function gtargetOpts(P, ctx = null, o = {}) {   // o.target = the effective ?gtarget (session.js: 'auto' when the group is on by default), o.byDefault
  const v = o.target ?? P?.get?.('gtarget');
  if (!v || v === '0') return null;
  const num = (k, d) => { const x = parseFloat(P.get(k) ?? ''); return Number.isFinite(x) ? x : d; };
  let a = String(v).split(',').map(parseFloat), autoInfo = null, autoK = 1;   // autoK: the group's strength for this picture (hand-placed patch: 1)
  if (v === 'auto') {   // the patch places itself in front of the picture's camera; no ground in reach -> no patch for this photo
    const gy = ctx?.registry?.terrain?.heightAt || ctx?.layout?.groundHeight || null;
    const R = ctx?.camera && gy ? autoRect(ctx.camera, gy, { dMax: Math.max(1.5, Math.min(12, num('gtdmax', 4.5))), aMax: Math.max(1, Math.min(20, num('gtamax', 7))), aGrow: Math.max(1, Math.min(4, num('gtagrow', 2.25))), aNear: Math.max(0.5, num('gtanear', 1.6)), waterY: ctx.layout?.WATER_Y }) : null;
    if (!R) return null;
    autoK = nearK(R.auto.near, P);
    if (autoK <= 0) return null;   // the nearest visible ground is out of the group's range: no patch; the session sets the hook's pmGK to 0
    a = [R.cx, R.cz, R.size, R.yaw / D2R, R.sizeV]; autoInfo = { ...R.auto, k: +autoK.toFixed(4) };
  }
  const pos = a.length >= 2 && Number.isFinite(a[0]) && Number.isFinite(a[1]);
  return {
    auto: autoInfo, k: autoK,
    cx: pos ? a[0] : -10.75, cz: pos ? a[1] : -1.9, size: pos && a[2] > 0 ? Math.min(8, a[2]) : 2.0, yaw: pos && Number.isFinite(a[3]) ? a[3] * D2R : 0,
    sizeV: pos && a[4] > 0 ? Math.min(8, a[4]) : (pos && a[2] > 0 ? Math.min(8, a[2]) : 2.0),   // depth along V (default = square)
    border: Math.max(0.02, Math.min(1, num('gtborder', v === 'auto' ? 0.35 : 0.2))), spacing: Math.max(0.002, Math.min(0.05, num('gtsp', 0.005))),
    disp: P.get('gtdisp') !== '0', microK: Math.max(0, num('gtmicro', 1)), mesoK: Math.max(0, num('gtmeso', 1)), filletK: Math.max(0, num('gtfillet', 1)),
    pebbles: P.get('gtpebbles') != null ? P.get('gtpebbles') !== '0' : !o.byDefault, density: Math.max(0, num('gtdensity', 1)), seed: Math.round(num('gtseed', 7)),
    junction: P.get('gtjn') !== '0', reseat: P.get('gtreseat') !== '0', plants: P.get('gtplants') !== '0',
    planes: !!puddleOpts(P).on,   // traced puddle planes on this build -> the patch makes no water of its own (see buildTarget)
    planeCap: P.get('gtplanecap') !== '0',   // ... and its ground goes UNDER the plane inside the plane's outline (0 = ablation: the relief pokes through)
  };
}

/** the patch height (m) + matint's puddle mask as an RGBA8 layer: r = lo byte, a = hi byte of the 16-bit height, g = pud, b = valid.
 *  Rows follow the bake camera of bake.patchTiles (v = 1 at grid row j = 0), so one affine serves the three patch layers. */
/**
 * The traced puddle planes (photomode/puddles.js mesh: flat triangles in world space, one level per puddle) over the patch grid:
 * { plane: Float32Array(nu * nv) = the plane's world y at each cell (NaN = no plane there), cells }.
 */
export function planeGrid(grid, mesh) {
  const { nu, nv } = grid, plane = new Float32Array(nu * nv).fill(NaN);
  const g = mesh?.geometry, p = g?.attributes?.position, ix = g?.index || null;
  if (!p) return { plane, cells: 0, tris: 0 };
  mesh.updateWorldMatrix?.(true, false);
  const e = mesh.matrixWorld.elements, nT = Math.floor((ix ? ix.count : p.count) / 3), V = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  let cells = 0, tris = 0;
  for (let t = 0; t < nT; t++) {
    for (let c = 0; c < 3; c++) {
      const i = ix ? ix.getX(t * 3 + c) : t * 3 + c, x = p.getX(i), y = p.getY(i), z = p.getZ(i);
      const wx = e[0] * x + e[4] * y + e[8] * z + e[12], wy = e[1] * x + e[5] * y + e[9] * z + e[13], wz = e[2] * x + e[6] * y + e[10] * z + e[14];
      const [fi, fj] = grid.ij(wx, wz); V[c][0] = fi; V[c][1] = fj; V[c][2] = wy;
    }
    const i0 = Math.max(0, Math.ceil(Math.min(V[0][0], V[1][0], V[2][0]) - 1e-6)), i1 = Math.min(nu - 1, Math.floor(Math.max(V[0][0], V[1][0], V[2][0]) + 1e-6));
    const j0 = Math.max(0, Math.ceil(Math.min(V[0][1], V[1][1], V[2][1]) - 1e-6)), j1 = Math.min(nv - 1, Math.floor(Math.max(V[0][1], V[1][1], V[2][1]) + 1e-6));
    if (i0 > i1 || j0 > j1) continue;
    const ax = V[0][0], ay = V[0][1], bx = V[1][0] - ax, by = V[1][1] - ay, cx = V[2][0] - ax, cy = V[2][1] - ay, den = bx * cy - cx * by;
    if (Math.abs(den) < 1e-12) continue;
    tris++;
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const px = i - ax, py = j - ay, u = (px * cy - cx * py) / den, v = (bx * py - px * by) / den;
      if (u < -1e-6 || v < -1e-6 || u + v > 1 + 1e-6) continue;
      const y = V[0][2] + u * (V[1][2] - V[0][2]) + v * (V[2][2] - V[0][2]), k = j * nu + i;
      if (Number.isNaN(plane[k])) { cells++; plane[k] = y; } else if (y > plane[k]) plane[k] = y;
    }
  }
  return { plane, cells, tris };
}

function heightTexture(S, y0, yRange) {
  const g = S.grid, data = new Uint8Array(TILE * TILE * 4);
  let bad = 0;
  for (let r = 0; r < TILE; r++) {
    const fj = (1 - (r + 0.5) / TILE) * (g.nv - 1);
    for (let c = 0; c < TILE; c++) {
      const fi = ((c + 0.5) / TILE) * (g.nu - 1), x = g.x(fi, fj), z = g.z(fi, fj), o = (r * TILE + c) * 4;
      const h = S.height(x, z);
      if (!Number.isFinite(h)) { bad++; continue; }   // not terrain: valid 0 (the reader divides by the valid weight)
      const q = Math.max(0, Math.min(65535, Math.round((h - y0) / yRange * 65535)));
      data[o] = q & 255; data[o + 3] = q >> 8; data[o + 1] = Math.round(255 * S.pudAt(x, z)); data[o + 2] = 255;
    }
  }
  const t = new THREE.DataTexture(data, TILE, TILE, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.name = 'pm_patch_height'; t.colorSpace = THREE.NoColorSpace; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearFilter; t.generateMipmaps = false;
  t.userData.pmSmall = true; t.needsUpdate = true;
  return { tex: t, bad };
}

/** the rock material of contact's loose pieces (aRock + aCtCol): the registry on ?ctmicro pages, else the material of contact's rubble */
function pieceMaterial(ctx) {
  const m = ctx.registry?.ctMats?.taihu;
  if (m) return m;
  let found = null;
  const root = ctx.scene.children.find((c) => c.name === 'contact');
  root?.traverse((o) => { if (!found && o.isInstancedMesh && o.geometry?.attributes?.aCtCol && o.geometry.attributes.aRock && o.material && !Array.isArray(o.material)) found = o.material; });
  return found;
}

/** a copy of the rock material for LOOSE pieces: same shader hooks and live state, but no userData.pmJunction - the real-time shader
 *  never blends loose pieces toward the ground (rockery/material.js: rkKind gate), and the tracer's per-hit junction keys on that marker
 *  (materials.js J1), so pebbles on the shared material would come out soil-coloured. Built like the capture copies (capture.js). */
function looseCopy(pm) {
  if (!pm || !pm.userData?.pmJunction) return pm;
  const m = new pm.constructor();
  const ud = pm.userData; pm.userData = {};
  try { m.copy(pm); } finally { pm.userData = ud; }
  m.onBeforeCompile = pm.onBeforeCompile; m.customProgramCacheKey = pm.customProgramCacheKey;
  m.userData = Object.assign(Object.create(ud), { pmJunction: null });   // a wrapper: the live userData is not written
  m.name = pm.name;   // the registry classifies rock materials by NAME (triplanar library): keep it
  return m;
}

/**
 * Build the patch. `bake` = this build's planBake() after setup(); `classify` = the registry's classify (for the pebble items).
 * Returns { grid, surf, tiles, textures, items, reseat, stats, dispose() }; sets bake.patch when the displaced geometry is on.
 */
export async function buildTarget(ctx, bake, renderer, classify, O) {
  const t0 = performance.now(), warn = [];
  const grid = dispGrid({ cx: O.cx, cz: O.cz, yaw: O.yaw, su: O.size + 2 * O.border, sv: (O.sizeV || O.size) + 2 * O.border, spacing: O.spacing });
  const xs = [], zs = [];
  for (const [i, j] of [[0, 0], [grid.nu - 1, 0], [0, grid.nv - 1], [grid.nu - 1, grid.nv - 1]]) { xs.push(grid.x(i, j)); zs.push(grid.z(i, j)); }
  const rect = { x0: Math.min(...xs), z0: Math.min(...zs), x1: Math.max(...xs), z1: Math.max(...zs) };
  const st = { k: O.k ?? 1, planes: !!O.planes, auto: O.auto || null, centre: [+O.cx.toFixed(3), +O.cz.toFixed(3)], size: [+O.size.toFixed(3), +(O.sizeV || O.size).toFixed(3)], border: O.border, yawDeg: +(O.yaw / D2R).toFixed(2), grid: [grid.nu, grid.nv], spacing: +grid.du.toFixed(5), rect, disp: O.disp };

  // 1 contact's fine field window + matint's trunk uniforms (order agreed 11-10: refine -> updateTrees -> capture)
  let CONTACT = null, filletHeight = null;
  try { CONTACT = (await import('../../../modules/contact/field.js')).CONTACT || null; } catch (e) { warn.push('contact field: ' + String(e).slice(0, 160)); }
  if (CONTACT?.ready && typeof CONTACT.refine === 'function') { try { st.refine = CONTACT.refine(rect, 0.01, 0.4) || null; } catch (e) { warn.push('CONTACT.refine: ' + String(e).slice(0, 160)); } }
  try { const F = await import('../../../modules/contact/fillet.js'); if (F.FILLET_ON && CONTACT?.ready && O.filletK > 0) filletHeight = (x, z) => F.filletHeight(CONTACT, x, z); } catch (e) { warn.push('contact fillet: ' + String(e).slice(0, 160)); }
  st.fillet = !!filletHeight;
  const TL = ctx.registry?.terrainLayers;
  if (typeof TL?.updateTrees === 'function') { try { st.trees = TL.updateTrees(); } catch (e) { warn.push('updateTrees: ' + String(e).slice(0, 160)); } }

  // 2 heights: the ground everywhere (also under baked stones), then which cells have something baked lying on the ground
  const H = bake.captureHeights(renderer, grid, { groundOnly: true });
  const hs = { ...(bake.stats.heights || {}) };
  const Hall = bake.captureHeights(renderer, grid);
  const n = grid.nu * grid.nv, cov = new Uint8Array(n);
  let nCov = 0, nGround = 0, hasRelief = false;
  for (let k = 0; k < n; k++) {
    if (H[k * 4 + 3] >= 0.5) { nGround++; if (Hall[k * 4 + 3] < 0.5) { cov[k] = 1; nCov++; } if (H[k * 4 + 1] !== 0 || H[k * 4 + 2] !== 0) hasRelief = true; }
  }
  // + the BUILT footprints of contact's fine field: stepping stones / slabs / plinths are ordinary traced meshes (not baked ones), so the
  //   plain capture does not see them. Strictly inside the footprint only (distance 0 at 1 cm): the soil still laps the stone's rim.
  let nBuilt = 0, nNat = 0;
  if (CONTACT?.ready && typeof CONTACT.atFine === 'function') {
    for (let j = 0; j < grid.nv; j++) for (let i = 0; i < grid.nu; i++) {
      const k = j * grid.nu + i;
      if (cov[k] || H[k * 4 + 3] < 0.5) continue;
      const c = CONTACT.atFine(grid.x(i, j), grid.z(i, j));
      if (c.fine && c.built <= 1e-6) { cov[k] = 1; nBuilt++; }
      else if (c.fine && c.nat <= 1e-6) { cov[k] = 2; nNat++; }   // natural footprint: hold the mound's rim height under the rock (no wall at its foot, no sink)
    }
  }
  st.capture = { ground: nGround, covered: nCov, built: nBuilt, natural: nNat, cells: n, relief: hasRelief, ms: [hs.ms ?? null, bake.stats.heights?.ms ?? null] };
  if (!nGround) throw new Error('gtarget: no terrain ground under the patch rectangle');
  if (!hasRelief) warn.push('height capture has no micro / meso relief (matint mtBakeH absent?): the patch is the coarse ground + fillet');

  // 3 the displaced surface (ablation ?gtdisp=0: the same surface with every term off = the coarse ground, not routed as geometry)
  const kk = O.disp ? 1 : 0;
  let PG = null;   // the traced puddle planes over this patch (planes-on builds; the session passes the built puddle mesh as O.planeMesh)
  if (O.planes && O.planeCap && O.planeMesh) { try { PG = planeGrid(grid, O.planeMesh); if (!PG.cells) PG = null; } catch (e) { warn.push('planeGrid: ' + String(e).slice(0, 160)); PG = null; } }
  st.plane = O.planes ? { cap: !!O.planeCap, mesh: !!O.planeMesh, cells: PG ? PG.cells : 0, tris: PG ? PG.tris : 0 } : null;
  const S = buildDisplaced(grid, H, { fillet: filletHeight, fade: O.border, covered: cov, microK: kk * O.microK, mesoK: kk * O.mesoK, filletK: kk * O.filletK, pudFlat: O.planes ? 0 : 1, plane: PG ? PG.plane : null, amp: O.k ?? 1 });
  if (O.planes) S.pud.fill(0);   // puddle planes on: the plane is the water; no under-water mask for the hook (no gloss, no film level, full normal on the wet floor)
  st.surface = { ...S.stats, dMin: +(S.stats.dMin * 1000).toFixed(2), dMax: +(S.stats.dMax * 1000).toFixed(2), unit: 'mm' };
  if (O.disp) {
    bake.patch = {
      grid, positions: S.positions, normals: S.normals, coarseY: S.coarseY, index: S.index, cls: 1, spacing: grid.du, emitted: false, stats: {},
      clip: (ax, az, bx, bz, cx, cz) => clipOutside(grid, ax, az, bx, bz, cx, cz),
    };
    st.route = bake.patch.stats;   // filled by convert.js prepareBaked
  }

  // 4 patch tiles
  let y0 = Infinity, y1 = -Infinity;
  for (let k = 0; k < n; k++) { const y = S.y[k]; if (Number.isFinite(y)) { if (y < y0) y0 = y; if (y > y1) y1 = y; } }
  y0 -= 0.05; const yRange = Math.max(0.2, y1 - y0 + 0.05);
  const ht = heightTexture(S, y0, yRange);
  const pt = bake.patchTiles(grid);
  const tiles = { aff: pt.aff, size: TILE, texelM: grid.su / TILE, y0, yRange, texH: ht.tex, texAlbedo: O.junction ? pt.texAlbedo : null, texOrm: O.junction ? pt.texOrm : null };
  const textures = [tiles.texH, tiles.texAlbedo, tiles.texOrm].filter(Boolean);
  st.tiles = { layers: textures.length, texelMM: +(tiles.texelM * 1000).toFixed(2), y0: +y0.toFixed(3), yRange: +yRange.toFixed(3), invalidTexels: ht.bad };

  // 5 loose material on the displaced surface (contact's microPatch: pure data; the matrices are composed here)
  const meshes = [], disposables = [ht.tex];
  if (O.pebbles && O.density > 0) {
    try {
      const M = await import('../../../modules/contact/micro.js');
      const lt = ctx.registry?.litterTpl || null, pm0 = pieceMaterial(ctx), pm = looseCopy(pm0);
      if (pm && pm !== pm0) disposables.push(pm);
      const mp = M.microPatch(rect, { CONTACT: CONTACT?.ready ? CONTACT : null, litterTpl: lt, seed: O.seed, density: O.density, surface: (x, z) => S.height(x, z) });
      const groups = new Map();
      let dropped = 0;
      for (const o of mp.instances) {
        if (!Number.isFinite(o.y) || !o.n || !o.n.every(Number.isFinite) || !S.inside(o.x, o.z)) { dropped++; continue; }
        const key = o.kind + ':' + o.t;
        let a = groups.get(key); if (!a) groups.set(key, a = []);
        a.push(o);
      }
      const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), qy = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3(), nn = new THREE.Vector3(), UP = new THREE.Vector3(0, 1, 0);
      const counts = {}; let verts = 0, noMat = 0;
      for (const [key, list] of groups) {
        const kind = key.split(':')[0], t = +key.split(':')[1];
        const src = (kind === 'pebble' ? mp.templates.pebble : kind === 'clod' ? mp.templates.clod : mp.templates.leaf)[t];
        const mat = kind === 'leaf' ? lt?.material : pm;
        if (!src || !mat) { noMat += list.length; continue; }
        const geo = src.clone();   // contact's templates are cached: the per-instance colour attribute goes on a copy
        const im = new THREE.InstancedMesh(geo, mat, list.length);
        const cc = kind === 'leaf' ? null : new Float32Array(list.length * 3);
        list.forEach((o, i) => {
          nn.set(o.n[0], o.n[1], o.n[2]).normalize();
          q.setFromUnitVectors(UP, nn); qy.setFromAxisAngle(UP, o.yaw); q.multiply(qy);   // tilt to the ground, turn about its normal
          p.set(o.x, o.y, o.z); s.set(o.scale[0], o.scale[1], o.scale[2]);
          m4.compose(p, q, s); im.setMatrixAt(i, m4);
          if (cc && o.color) { cc[i * 3] = o.color[0]; cc[i * 3 + 1] = o.color[1]; cc[i * 3 + 2] = o.color[2]; }
        });
        if (cc) geo.setAttribute('aCtCol', new THREE.InstancedBufferAttribute(cc, 3));
        im.instanceMatrix.needsUpdate = true; im.name = 'gtarget_' + kind + '_' + t; im.frustumCulled = false;
        im.userData.gtarget = true;   // already on the displaced surface: never re-seated
        im.userData.pmNoJunction = true;   // a loose piece (contact's mesh flag, honoured by materials.js once deperf's hook lands; the marker-less material copy already covers it)
        im.updateMatrixWorld(true);
        meshes.push(im); disposables.push(geo);
        counts[kind] = (counts[kind] || 0) + list.length; verts += geo.attributes.position.count * list.length;
      }
      st.pebbles = { ...counts, verts, groups: meshes.length, dropped, noMaterial: noMat, pieceMaterial: pm ? pm.name || pm.type : null, litter: !!lt?.material, contact: mp.stats };
      if (noMat) warn.push(`${noMat} loose pieces without a material (contact rock material / matint litter material not found)`);
    } catch (e) { warn.push('microPatch: ' + String(e && e.stack || e).slice(0, 300)); st.pebbles = { error: String(e).slice(0, 200) }; }
  } else st.pebbles = null;
  const items = [];
  for (const o of meshes) {
    const handlers = [o.material && o.material.visible !== false ? classify(o.material, o) : null];
    if (handlers[0]) items.push({ mesh: o, mats: [o.material], handlers, multi: false, root: 'gtarget' });
  }

  // 6 reseat rules for convert.js fillBuffers: mode(mesh, root) -> 0 none | 1 per instance / per object origin | 2 per vertex (draped)
  const B3 = new THREE.Box3(), rs = { rest: 0, restMoved: 0, drape: 0, plantsRest: 0, plantsDrape: 0, names: [] };
  const overlaps = (mesh) => {
    const g = mesh.geometry; if (!g) return false;
    if (mesh.isInstancedMesh) { if (!mesh.boundingBox) mesh.computeBoundingBox(); B3.copy(mesh.boundingBox).applyMatrix4(mesh.matrixWorld); }
    else { if (!g.boundingBox) g.computeBoundingBox(); B3.copy(g.boundingBox).applyMatrix4(mesh.matrixWorld); }
    return B3.max.x >= rect.x0 && B3.min.x <= rect.x1 && B3.max.z >= rect.z0 && B3.min.z <= rect.z1;
  };
  const note = (mesh, k) => { rs[k]++; if (rs.names.length < 40) rs.names.push((mesh.name || mesh.material?.name || '?') + ':' + k); };
  // ground that lies under the water line (pond floor at the bank): what grows / floats above it is not carried by the floor's relief
  const WY = Number.isFinite(ctx.layout?.WATER_Y) ? ctx.layout.WATER_Y + 0.02 : -Infinity;
  const underWater = (x, z) => { const s0 = S.surface(x, z); return s0 !== null && s0 - S.dispAt(x, z) < WY; };
  const reseat = !O.disp || !O.reseat ? null : {
    mode(mesh, root) {
      const ud = mesh.userData || {};
      if (ud.gtarget || ud.pmSkip) return 0;
      if (ud.pmGroundRest) { if (!overlaps(mesh)) return 0; note(mesh, 'rest'); return 1; }
      if (ud.pmGroundDrape) { if (!overlaps(mesh)) return 0; note(mesh, 'drape'); return 2; }
      if (O.plants && root === 'plants') {
        if (!overlaps(mesh)) return 0;
        if (mesh.isInstancedMesh) { note(mesh, 'plantsRest'); return 3; }   // 3 = rest, only instances whose origin is on the ground
        note(mesh, 'plantsDrape'); return 2;
      }
      return 0;
    },
    /** displacement (m) for an instance whose origin is (x, y, z); generic = untagged: only when the origin sits within 8 cm of the coarse ground */
    rest(x, y, z, generic) {
      if (!S.inside(x, z)) return 0;
      const d = S.dispAt(x, z);
      if (generic) { const s0 = S.surface(x, z); if (s0 === null || Math.abs(y - (s0 - d)) > 0.08 || s0 - d < WY) return 0; }
      if (d !== 0) rs.restMoved++;
      return d;
    },
    baseAt: (x, z) => { const b = S.baseAt(x, z); return b !== 0 && underWater(x, z) ? 0 : b; },
    stats: rs,
  };
  st.reseat = reseat ? rs : null;
  st.warn = warn; st.ms = Math.round(performance.now() - t0);
  for (const w of warn) console.warn('[photomode] gtarget:', w);
  console.log('[photomode] gtarget ' + JSON.stringify({ ...st, reseat: undefined, route: undefined }));
  return {
    grid, surf: S, tiles, textures, items, reseat, stats: st,
    dispose() { for (const d of disposables) { try { d.dispose(); } catch { /* disposed */ } } for (const t of [tiles.texAlbedo, tiles.texOrm]) t?.dispose?.(); },
  };
}
