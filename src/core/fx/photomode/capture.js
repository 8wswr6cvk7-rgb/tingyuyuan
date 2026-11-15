// photomode/capture.js — per-vertex MATERIAL CAPTURE with the real-time shaders.
//
// Modules colour their surfaces in onBeforeCompile patches (vertex colours used as data, per-stone / per-tile
// variation attributes, wetness from the rain-occlusion map, algae bands, baked lamp glow on window paper,
// emissive drivers ...). Re-implementing each of those for the tracer is impossible, so every vertex of every
// converted mesh is rendered ONCE as a point with its own real-time material, with its texture maps swapped
// for white: the shader then outputs exactly the per-vertex multipliers it applies on top of the maps:
//   out0 = (diffuseColor.rgb, roughnessFactor)        -> tint (vertex colour layer) + roughness multiplier
//   out1 = (totalEmissiveRadiance, metalnessFactor)    -> emission mask + metalness
// The tracer keeps the maps (albedo / normal / ORM / alpha / emissive) and multiplies these per-vertex values
// back in (ptshader.js). Points land on a 4096-wide MRT grid at (base + instance * vCount + vertexID).
import * as THREE from 'three';
import { dpParam, studyCamProtect } from './ptshader.js';
import { PM_WALL_CAPTURE } from './deperfpt.js';
import { groundPtOn, groundPtState } from './groundpt.js';   // r7 s3 GROUND V1: is the PT junction compiled on this page (CAP_JN)

export const CAP_W = 4096;
const CAP_BATCH = 4e6, CAP_ROWS = 512;   // r6: points per capture render batch, rows per readback band
const PM_TRACE = typeof location !== 'undefined' && /[?&]pmtrace=1/.test(location.search);   // r6: performance marks 'pm:<step>' for long-task attribution
const pmMark = (l) => { if (PM_TRACE) performance.mark('pm:' + l); };
// r7 s3 parity 11-06 (BSOD 0x119 in the photo build phase): ?pmgputime=1 = syncGPU-bracketed GPU time of every capture batch, bake
// render and the tracer texture upload (window.__pmGpuT { cap, bake, upload: [ms] } + '[phase] gpu ...' console lines). Diagnostic only:
// without the switch gpuTimed() just calls f() (no finish, same GL calls).
export const PM_GPUT = typeof location !== 'undefined' && /[?&]pmgputime=1/.test(location.search);
export const pmGpuT = (k, ms, info) => { try { const T = (window.__pmGpuT ||= {}); (T[k] ||= []).push(Math.round(ms * 10) / 10); console.log(`[phase] gpu ${k} ${ms.toFixed(1)} ms ${info ?? ''}`); } catch { /* */ } };
// wall = syncGPU-bracketed (includes the GPU process's first-draw shader compile); <k>Exec = EXT_disjoint_timer_query_webgl2 TIME_ELAPSED =
// GPU EXECUTION only (what a Windows TDR watchdog sees), resolved asynchronously (WebGL query results appear after the task ends).
let TQX; const TQP = [];
const tqPoll = (gl) => { for (let i = TQP.length - 1; i >= 0; i--) { const p = TQP[i]; if (!gl.getQueryParameter(p.q, gl.QUERY_RESULT_AVAILABLE)) { if (++p.tries < 600) continue; pmGpuT(p.k + 'Exec', -1, 'no result ' + p.info); } else { const dj = gl.getParameter(TQX.GPU_DISJOINT_EXT); pmGpuT(p.k + 'Exec', dj ? -1 : gl.getQueryParameter(p.q, gl.QUERY_RESULT) / 1e6, (dj ? 'DISJOINT ' : '') + p.info + ' (wall ' + p.wall.toFixed(1) + ' ms)'); } gl.deleteQuery(p.q); TQP.splice(i, 1); } if (TQP.length) setTimeout(() => tqPoll(gl), 100); };
export const gpuTimed = (renderer, k, info, f) => {
  if (!PM_GPUT) return f();
  const gl = renderer.getContext();
  if (TQX === undefined) { TQX = gl.getExtension('EXT_disjoint_timer_query_webgl2') || null; console.log('[phase] gpu timer query ' + (TQX ? 'available' : 'NOT available')); }
  syncGPU(renderer); const a = performance.now();
  const q = TQX ? gl.createQuery() : null; if (q) gl.beginQuery(TQX.TIME_ELAPSED_EXT, q);
  let r; try { r = f(); } finally { if (q) gl.endQuery(TQX.TIME_ELAPSED_EXT); }
  syncGPU(renderer); const wall = performance.now() - a, inf = typeof info === 'function' ? info() : info;
  pmGpuT(k, wall, inf);
  if (q) { TQP.push({ q, k, info: inf, wall, tries: 0 }); if (TQP.length === 1) setTimeout(() => tqPoll(gl), 50); }
  return r;
};
// syncGPU: a REAL wait for every GL command issued so far (a 1 x 1 RGBA8 readback; ANGLE D3D11 copies + maps it in order behind the queued
// work). gl.finish() does not wait in Chrome: the t10 run (11-06 18:30Z) measured 0.2 ms per 3 x 3 tracer tile that really took ~50-90 ms.
const SYNC_RT = new WeakMap(), SYNC_PX = new Uint8Array(4);
export function syncGPU(renderer) {
  let rt = SYNC_RT.get(renderer);
  if (!rt) { rt = new THREE.WebGLRenderTarget(1, 1, { depthBuffer: false }); renderer.initRenderTarget(rt); SYNC_RT.set(renderer, rt); }
  renderer.readRenderTargetPixels(rt, 0, 0, 1, 1, SYNC_PX);
}

const VERT_TAIL = /* glsl */`
	{
		int pmI = pmCapBase + gl_InstanceID * pmCapCount + gl_VertexID;
		gl_Position = vec4( ( float( pmI % ${CAP_W} ) + 0.5 ) * pmCapInv.x * 2.0 - 1.0, ( float( pmI / ${CAP_W} ) + 0.5 ) * pmCapInv.y * 2.0 - 1.0, 0.0, 1.0 );
		gl_PointSize = 1.0;
	}
`;
const FRAG_TAIL = /* glsl */`
	#if defined( STANDARD ) || defined( PHYSICAL )
		gl_FragColor = vec4( max( diffuseColor.rgb, vec3( 0.0 ) ), roughnessFactor );
		pmCapOut1 = vec4( max( totalEmissiveRadiance, vec3( 0.0 ) ), metalnessFactor );
	#else
		gl_FragColor = vec4( max( diffuseColor.rgb, vec3( 0.0 ) ), 1.0 );
		pmCapOut1 = vec4( 0.0, 0.0, 0.0, 0.0 );
	#endif
`;

function insertBeforeLastBrace(src, code) { const i = src.lastIndexOf('}'); return src.slice(0, i) + code + src.slice(i); }
/**
 * Everything the capture reads (diffuseColor, roughness / metalness factors, totalEmissiveRadiance, the material
 * library's wetness / macro patches) is final before the lighting stage: main() is cut there. The lit part —
 * shadow filtering and every FX lighting patch (GI, contact shadows, SSR ...) — is most of each program's
 * compile time. Falls back to appending at the end of main() when the anchors are missing.
 */
export function truncateAtLighting(fs, tail) {
  // ANGLE / D3D11 rasterises the capture's points as BACK-facing: faceDirection = -1 would flip double-sided
  // normals (the material library's wetness then treats every surface as a dry underside) and pick the plants'
  // underside tints (dark purple lily-pad backs on every pad). Captures always see the front face.
  fs = fs.replace('#include <normal_fragment_begin>', THREE.ShaderChunk.normal_fragment_begin).replace(/gl_FrontFacing/g, 'true');
  let i = -1;
  for (const a of ['#include <lights_physical_fragment>', '#include <lights_fragment_begin>']) { const k = fs.indexOf(a); if (k >= 0 && (i < 0 || k < i)) i = k; }
  const m = fs.lastIndexOf('void main()');
  if (i < 0 || m < 0 || i < m) return insertBeforeLastBrace(fs, tail);
  return fs.slice(0, i) + tail + '\n}\n';
}

let WHITE = null;
function white() {
  if (!WHITE) { WHITE = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1); WHITE.needsUpdate = true; WHITE.colorSpace = THREE.NoColorSpace; }
  return WHITE;
}

// point-cloud views of the live geometries (shared attributes, no index), one per mesh, reused across sessions
const GEO = new Map();
// r5: temporary geometries of a build (diet subsets, foliage proxies): their wrappers are released right after the
// capture. A wrapper left behind kept its VAO -> the (already disposed) subset buffers stayed alive on the GPU and
// their arrays in three's binding-state cache: +0.3-0.5 GB per photo, WebGL context lost after ~9 photos (measured).
const TEMP = new WeakSet();
export function markTemporary(g) { if (g) TEMP.add(g); return g; }
function releaseWrapper(e, temp = false) {
  if (!e) return;
  const g = e.g;
  // shared with a LIVE geometry: detach first, never delete their GL buffers. r6: a temporary source (diet subset,
  // foliage proxy: several M vertices, ~0.3 GB) keeps its attributes on the wrapper, so dispose() also deletes the GL
  // buffers the capture uploaded for them right away instead of waiting for the garbage collector
  if (!temp) { for (const name of Object.keys(g.attributes)) g.deleteAttribute(name); g.setIndex(null); }
  g.dispose();                                                            // frees the wrapper's VAOs / binding states
}
function captureGeometry(mesh, count) {
  const src = mesh.geometry;
  let e = GEO.get(mesh.uuid);
  if (!e || e.src !== src || e.instanced !== !!mesh.isInstancedMesh) {
    releaseWrapper(e);
    const g = mesh.isInstancedMesh ? new THREE.InstancedBufferGeometry() : new THREE.BufferGeometry();
    e = { g, src, instanced: !!mesh.isInstancedMesh };
    GEO.set(mesh.uuid, e);
  }
  const g = e.g;
  for (const [name, a] of Object.entries(src.attributes)) if (g.attributes[name] !== a) g.setAttribute(name, a);
  g.setDrawRange(0, count);
  if (mesh.isInstancedMesh) {
    if (g.attributes.instanceMatrix !== mesh.instanceMatrix) g.setAttribute('instanceMatrix', mesh.instanceMatrix);
    if (mesh.instanceColor && g.attributes.instanceColor !== mesh.instanceColor) g.setAttribute('instanceColor', mesh.instanceColor);
    g.instanceCount = mesh.count;
  }
  return g;
}

const defOBC = THREE.Material.prototype.onBeforeCompile, defKey = THREE.Material.prototype.customProgramCacheKey;

/**
 * Capture variant of a live material (maps -> white, outputs per-vertex multipliers). Cached per (mesh, material,
 * instancing) so its program survives between photo sessions; the material state (emissive drivers, colours)
 * is re-copied from the live material every session.
 */
const MAT = new Map();
// r7 s2 fix2 W5b: ?pmcapedge=<m> (cleanup: default 0 = off = fix1; .15 = fix2): joint distance floor of the terrain stone tops in the capture;
// ?pmcapnoise=1 (fix2) = the capture reads stone.js's value noise tsN() at its mean 0.5; cleanup default: per vertex (fix1)
let CAP_EDGE = 0, CAP_NOISE = false;
// r7 s3 M4 (r7_s3_deperf, ?pmdpcap=1|edge|grime): the round-4 EDGE / GRIME blocks fire per VERTEX here (points: no screen derivatives,
// vertices on the creases) -> the worn-arris tint / chips / crease dirt / handled band at full strength on every corner vertex and the
// grime sampled at vertices, smeared over whole faces by the tracer. Neutralised in the capture program (GRIME then comes per hit:
// ptshader 35). Not for desk-room shots (studyCamProtect).
let CAP_DP = '', CAP_WALL = false;   // + ?pmdpwall: the garden plaster's lanes / lip / mottling / repairs leave the capture (deperfpt.js)
// r7 s3 parity #5 (?pmroofpot=1 | <mip texels>, DEFAULT ON since 2026-11-05 17:33Z = client decision 11-05; ?pmroofpot=0 = old capture): the library roof growth (materials/patch.js ROOF, MLIB_ROOFPOT) reads its
// moss POTENTIAL from the ORM map's blue channel (pans / under-laps high, cover crests low). The capture whitens every map -> pot = 1 at
// every vertex: moss at its maximum on the crests too, PT roofs greener and banded (parity P12). The capture program samples the REAL
// ORM map's blue channel instead, at a coarse mip (~CAP_ROOF texels across the map: a vertex stands for a few cm of tile, not one texel)
let CAP_ROOF = 0;
const ROOF_DEFAULT = true;   // r7 s3 parity #5: client yes 11-05 (STATE 09:35Z), flipped 2026-11-05 17:33Z while parity held the GPU lock
// r7 s3 parity (contact's report 11-04 21:27Z; ?pmcapicol, DEFAULT ON since 2026-11-05 17:33Z as a capture bug fix (planner 11-05, t2/icol A/B + guards); ?pmcapicol=0 = old): InstancedMesh.instanceColor never reached the
// CAPTURED albedo. The live program of an instanced-colour mesh gets USE_COLOR in its FRAGMENT stage (three: vertexColors ||
// instancingColor), so color_fragment does diffuseColor.rgb *= vColor; the capture draws THREE.Points (no instancingColor parameter):
// USE_INSTANCING_COLOR (our define) writes vColor in the vertex stage, but without USE_COLOR the fragment never multiplies it and the
// traced colour came out as if every instance were white (convert.js applies instanceColor only on a capture MISS). The switch mirrors
// the live program: USE_COLOR for the capture's fragment stage. captureVertices() also lists the captured instanced meshes whose
// instanceColor is not white (out.icol -> stats().scene.capture.icol), switch on or off, so the A/B knows where to look.
let CAP_ICOL = false;
// r7 s3 GROUND V1 (parity + contact 11-10): true on pages whose tracer applies contact's junction PER HIT (groundpt.js pmGJunction):
// the capture copy then opts out of the real-time junction (userData.ctJnOff on the copy only), else it would be applied twice.
let CAP_JN = false;
const CAP_JN_DEFS = ['CT_JN', 'CT_JN_CLS', 'CT_JN_GA', 'CT_JOIN'];   // contact's hook-written defines (rockery/material.js: rock hook + applyJunctionLib)
function captureMaterial(key, src, { instanced, instColor, base, count, invW, invH }) {
  let e = MAT.get(key);
  if (!e || e.src !== src || e.edge !== CAP_EDGE || e.noise !== CAP_NOISE || e.dp !== CAP_DP || e.wall !== CAP_WALL || e.roof !== CAP_ROOF || e.icol !== CAP_ICOL || e.jn !== CAP_JN) {
    e?.m.dispose();
    const m = new src.constructor();
    const U = { pmCapBase: { value: 0 }, pmCapCount: { value: 0 }, pmCapInv: { value: new THREE.Vector2() } };
    const obc = src.onBeforeCompile, ck = src.customProgramCacheKey;
    const W = white();
    m.onBeforeCompile = function (sh, r) {
      if (obc && obc !== defOBC) obc.call(this, sh, r);
      // library triplanar rocks sample their own maps: white too
      for (const k of ['mlTriMap', 'mlTriOrm']) if (sh.uniforms[k]) sh.uniforms[k] = { value: W };
      Object.assign(sh.uniforms, U);
      if (capDp && sh.uniforms.mlEdgeK && capDp !== 'grime') {   // wear 0, chips 0, crease dirt 0, handled band 0 (copies: the live uniforms stay)
        const K = sh.uniforms.mlEdgeK.value, C = sh.uniforms.mlEdgeC.value, H = sh.uniforms.mlEdgeH.value;
        sh.uniforms.mlEdgeK = { value: new THREE.Vector4(K.x, K.y, 0, 0) }; sh.uniforms.mlEdgeC = { value: new THREE.Vector4(C.x, C.y, 0, C.w) };
        sh.uniforms.mlEdgeH = { value: new THREE.Vector4(0, H.y, H.z, H.w) };
      }
      if (capDp && sh.uniforms.mlGrime && capDp !== 'edge') { sh.uniforms.mlGrime = { value: new THREE.Vector4(0, 0, 0, 0) }; sh.uniforms.mlGrime2 = { value: new THREE.Vector4(0, 0, 0, 0) }; }
      sh.vertexShader = 'uniform int pmCapBase;\nuniform int pmCapCount;\nuniform vec2 pmCapInv;\n' + insertBeforeLastBrace(sh.vertexShader, VERT_TAIL);
      // r7 s2 fix1 W10 (r7_s2_pt_surf): tree bark mixes its moss / lichen toward CONSTANT colours over the bark map (trees/tree_mats.js);
      // the mean-map capture cannot tell that part from the map-modulated bark. The bark capture also writes the constant-colour
      // weight w = moss + (1 - moss) x min(lichen, .85) into out1.r (bark is never emissive: convert.js reads it only for bark slots)
      let fsB = sh.fragmentShader, tail = FRAG_TAIL;
      if (capWall && fsB.includes(PM_WALL_CAPTURE[2][0])) for (const [a, b] of PM_WALL_CAPTURE) fsB = fsB.replace(a, b);
      if (capRoof && src.roughnessMap?.image && fsB.includes('float pot = texelRoughness.b;')) {
        const im = src.roughnessMap.image, sz = Math.max(im.width || 1, im.height || 1), lod = Math.max(0, Math.log2(sz / capRoof));
        sh.uniforms.pmRoofOrm = { value: src.roughnessMap };   // the live ORM texture (the capture's own roughnessMap is white)
        fsB = 'uniform sampler2D pmRoofOrm;\n' + fsB.replace('float pot = texelRoughness.b;', `float pot = textureLod( pmRoofOrm, vRoughnessMapUv, ${lod.toFixed(2)} ).b;`);
      }
      // r7 s2 fix2 W5b (r7_s2_pt_surf): terrain/stone.js colours paving / step TOPS by the interpolated joint distance vStoneP.x
      // (grime within 1-3.5 cm of the joint, moss creeping .6-7 cm): captured AT the rim vertices (edge ~ 0: full grime + dark
      // olive moss) and interpolated by the tracer over the whole fan-triangulated top = brown treads, radial wedge streaks.
      // The capture reads the stone at edge >= capEdge (the clean interior; the thin joint band cannot be held per vertex).
      if (capEdge > 0 && fsB.includes('float edge = max( vStoneP.x, 0.0 )')) fsB = fsB.replace('float edge = max( vStoneP.x, 0.0 )', `float edge = max( vStoneP.x, ${capEdge.toFixed(4)} )`);
      // stone.js grain / pits / tooling / moss clumps are value noise at 1-40 cm (tsN): ONE sample per rim vertex of a fan-triangulated
      // top is aliasing - every rim vertex draws a random value and the tracer spreads it over its fan wedge (g_slabPath radial streak
      // burst, an orange 'browner moss' wedge). The capture takes the noise at its mean; the traced library map keeps the texture.
      if (capNoise && fsB.includes('float tsN( vec2 p ) {')) fsB = fsB.replace('float tsN( vec2 p ) {', 'float tsN( vec2 p ) { return 0.5; }\nfloat tsN_pmOrig( vec2 p ) {');
      if (/barkMossM/.test(fsB) && fsB.includes('float lm = ')) {
        fsB = 'float pmCapLm = 0.0;\n' + fsB.replace('float lm = ', 'float lm = pmCapLm = ');
        tail = FRAG_TAIL + '\n\tpmCapOut1.r = clamp( barkMossM, 0.0, 1.0 ) + ( 1.0 - clamp( barkMossM, 0.0, 1.0 ) ) * clamp( pmCapLm, 0.0, 0.85 );\n';
      }
      sh.fragmentShader = 'layout( location = 1 ) out highp vec4 pmCapOut1;\n' + truncateAtLighting(fsB, tail);
      // r4 video fix: material.defines reach both stages, but three defines USE_INSTANCING_COLOR for the VERTEX stage
      // only (the fragment gets USE_COLOR). Module code under '#if defined( USE_INSTANCING_COLOR )' in a fragment
      // shader (rockery pebbles: reads vColor as vec3) is dead code in real time and failed to compile here: undefine
      // it for the fragment stage, exactly like the live program
      if (instColor) sh.fragmentShader = ['#ifdef USE_INSTANCING_COLOR', '#undef USE_INSTANCING_COLOR', '#endif', ''].join('\n') + sh.fragmentShader;
      // r7 s3 parity ?pmcapicol=1: the fragment stage gets USE_COLOR like the live instanced-colour program (vColor = instanceColor (x color))
      if (instColor && capIcol) sh.fragmentShader = ['#if !defined( USE_COLOR ) && !defined( USE_COLOR_ALPHA )', '#define USE_COLOR', '#endif', ''].join('\n') + sh.fragmentShader;
    };
    const capEdge = CAP_EDGE, capNoise = CAP_NOISE, capDp = CAP_DP, capWall = CAP_WALL, capRoof = CAP_ROOF, capIcol = CAP_ICOL, capJn = CAP_JN;
    m.customProgramCacheKey = function () { return (ck && ck !== defKey ? ck.call(src) : '') + '|pmcapv4' + (capEdge > 0 ? 'e' + capEdge.toFixed(4) : '') + (capNoise ? 'n' : '') + (capDp ? 'd' + capDp : '') + (capWall ? 'w' : '') + (capRoof ? 'r' + capRoof : '') + (instanced ? 'i' : '') + (instColor ? 'c' : '') + (instColor && capIcol ? 'k' : '') + (capJn ? 'j' : ''); };
    e = { m, U, src, edge: capEdge, noise: capNoise, dp: capDp, wall: capWall, roof: capRoof, icol: capIcol, jn: capJn };
    MAT.set(key, e);
  }
  const m = e.m;
  // fresh copy of the live state (userData is shared by reference: Material.copy would JSON-clone it)
  const ud = src.userData; src.userData = {};
  const obc = m.onBeforeCompile, ck = m.customProgramCacheKey;
  try { m.copy(src); } finally { src.userData = ud; }
  m.userData = e.jn ? Object.assign(Object.create(ud), { ctJnOff: true }) : ud; m.onBeforeCompile = obc; m.customProgramCacheKey = ck;   // CAP_JN: a wrapper, the live userData is not written
  const W = white();
  for (const k of ['map', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'alphaMap', 'aoMap', 'clearcoatMap', 'clearcoatRoughnessMap', 'sheenColorMap', 'specularColorMap', 'specularIntensityMap', 'transmissionMap']) if (m[k]) m[k] = W;
  // r4 video fix: module shaders written for alpha-tested materials reference the alphaTest uniform directly
  // (trees: leaf cards), which three only declares while alphaTest > 0: keep a tiny threshold for those
  m.transparent = false; m.blending = THREE.NoBlending; m.alphaTest = src.alphaTest > 0 ? 1e-4 : 0; m.alphaToCoverage = false; m.alphaHash = false;
  m.depthTest = false; m.depthWrite = false; m.side = THREE.DoubleSide; m.fog = false;
  m.defines = Object.assign({}, src.defines || {});
  // CAP_JN copy: the live compile hook wrote its junction defines into src.defines; with userData.ctJnOff the hook skips its GLSL on
  // this copy, so the defines must go too (else: junction still compiled, and CT_JN_GA without mtGroundAt = compile error, 11-10)
  if (e.jn) for (const k of CAP_JN_DEFS) delete m.defines[k];
  if (instanced) m.defines.USE_INSTANCING = '';
  if (instColor) m.defines.USE_INSTANCING_COLOR = '';
  e.U.pmCapBase.value = base; e.U.pmCapCount.value = count; e.U.pmCapInv.value.set(invW, invH);
  return m;
}

/**
 * jobs: [{ mesh, material, base, count }] (count = vertices of mesh.geometry; instances = mesh.count)
 * total: texels needed. Returns { out0, out1 (Uint16 half floats, RGBA), width, height } or null.
 */
export async function captureVertices(ctx, jobs, total, cam, progress) {
  { const q = parseFloat(ctx?.params?.get?.('pmcapedge') ?? ''); CAP_EDGE = Number.isFinite(q) ? Math.max(0, Math.min(0.5, q)) : 0; CAP_NOISE = ctx?.params?.get?.('pmcapnoise') === '1'; }
  { const v = dpParam(ctx?.params, 'pmdpcap'), c = ctx?.camera ? new THREE.Vector3().setFromMatrixPosition(ctx.camera.matrixWorld) : null;
    CAP_DP = !v || v === '0' || studyCamProtect(ctx?.params, c) ? '' : v === 'edge' || v === 'grime' ? v : 'all';
    const w = dpParam(ctx?.params, 'pmdpwall'); CAP_WALL = !!w && w !== '0' && !studyCamProtect(ctx?.params, c); }
  { const v = ctx?.params?.get?.('pmroofpot') ?? (ROOF_DEFAULT ? '1' : null); const k = v === '1' ? 8 : parseFloat(v ?? ''); CAP_ROOF = Number.isFinite(k) && k >= 1 ? Math.min(256, Math.round(k)) : 0; }
  CAP_ICOL = (ctx?.params?.get?.('pmcapicol') ?? '1') !== '0';   // r7 s3 parity (see CAP_ICOL)
  // 11-11 parity: PER BUILD - the real-time junction leaves the capture only when THIS build has a target patch (its tiles carry the
  // per-hit junction). A build without one (distance rule: nearest ground >= 3 m) keeps the baked junction = the bake of a page
  // without the ground group (before: rocks lost the ground blend and the wet-up band there). ?pmcapjn=page = page-wide as before.
  CAP_JN = !!(groundPtOn() && groundPtState().junction && (ctx?.params?.get?.('pmcapjn') === 'page' || !ctx?.pmGround || ctx.pmGround.tgt));   // r7 s3 GROUND V1 (see CAP_JN)
  // r7 s2 CLEANUP S3: defaults back to OFF (= fix1; ?pmcapedge=.15&pmcapnoise=1 = fix2): A2 (@128) ce0 westCourt path 84.3 -> 81.5 (BEFORE 78.9):
  // the edge floor erased the joint grime on the small hex slabs (no wet / dry mottle); its gain (g_slabPath wedges weaker) was partial.
  const r = ctx.renderer;
  const H = Math.max(1, Math.ceil(total / CAP_W));
  const rt = new THREE.WebGLRenderTarget(CAP_W, H, { count: 2, type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false });
  const scene = new THREE.Scene();
  const mats = [], geos = [];
  // r7 s3 parity: captured instanced meshes with a non-white instanceColor (mean over the drawn instances; <= 12 listed). 11-05 (t2/icol
  // A/B): a material with vertexColors already has USE_COLOR in the capture fragment, so its instanceColor was always applied (hall_frame
  // tiles / leaves, hfmat.js): only meshes WITHOUT vertexColors are listed (the ones ?pmcapicol changes); the others are counted (vc)
  const icol = [], icolVc = new Set();
  for (const j of jobs) {
    const ic = j.mesh.isInstancedMesh && j.mesh.instanceColor?.array;
    if (!ic || icol.some((x) => x.uuid === j.mesh.uuid) || icolVc.has(j.mesh.uuid)) continue;
    const vc = !!j.material.vertexColors;
    if (!vc && icol.length >= 12) continue;
    const n = Math.min(j.mesh.count, Math.floor(ic.length / 3)); let r0 = 0, g0 = 0, b0 = 0;
    for (let i = 0; i < n; i++) { r0 += ic[3 * i]; g0 += ic[3 * i + 1]; b0 += ic[3 * i + 2]; }
    const m3 = n ? [r0 / n, g0 / n, b0 / n] : [1, 1, 1];
    if (Math.max(...m3.map((v) => Math.abs(1 - v))) <= 0.05) continue;
    if (vc) { icolVc.add(j.mesh.uuid); continue; }
    icol.push({ uuid: j.mesh.uuid, name: j.mesh.name || j.mesh.parent?.name || '?', mat: j.material.name || '?', n, mean: m3.map((v) => +v.toFixed(3)) });
  }
  if (icol.length || icolVc.size) console.info(`[photomode] capture: ${icol.length} instanced mesh(es) whose non-white instanceColor the capture misses without ?pmcapicol (${CAP_ICOL ? 'applied' : 'NOT applied'})${icol.length ? ': ' + icol.map((x) => `${x.name}/${x.mat} x${x.n} [${x.mean}]`).join(', ') : ''}; ${icolVc.size} more already applied through vertexColors`);
  for (const j of jobs) {
    const g = captureGeometry(j.mesh, j.count);
    const instanced = !!j.mesh.isInstancedMesh;
    const m = captureMaterial(j.mesh.uuid + ':' + j.material.uuid, j.material, { instanced, instColor: instanced && !!j.mesh.instanceColor, base: j.base, count: j.count, invW: 1 / CAP_W, invH: 1 / H });
    const p = new THREE.Points(g, m);
    p.matrixAutoUpdate = false; p.matrix.copy(j.mesh.matrixWorld); p.frustumCulled = false;
    p.userData.pmPts = j.count * (instanced ? j.mesh.count : 1);
    scene.add(p);
    mats.push(m); geos.push(g);
  }
  const prevRT = r.getRenderTarget(), prevTM = r.toneMapping, prevAuto = r.autoClear, prevShadow = r.shadowMap.enabled;
  const prevCol = r.getClearColor(new THREE.Color()), prevA = r.getClearAlpha();
  let out = null;
  const ms = {}; let t0 = performance.now();
  try {
    progress?.('编译材质采样…'); pmMark('cap:compile');
    r.toneMapping = THREE.NoToneMapping; r.shadowMap.enabled = false;
    // r5: compile the variants of the ACTUAL draw (render target = the capture MRT: no tone mapping / sRGB output
    // variant). compileAsync(scene) without the target compiled the canvas variants, so three then linked every
    // capture program synchronously inside r.render: 127 s in ONE task on the first photo (measured, hallFront).
    try {
      if (ctx.precompile) await ctx.precompile(scene, cam, { target: rt, scene });
      else { r.setRenderTarget(rt); try { await r.compileAsync(scene, cam); } finally { r.setRenderTarget(prevRT); } }
    } catch (e) { console.warn('[photomode] capture precompile', e); }
    ms.compile = Math.round(performance.now() - t0); t0 = performance.now();
    progress?.('采样材质…'); pmMark('cap:render');
    r.setRenderTarget(rt);
    r.setClearColor(new THREE.Color(-1, -1, -1), -1);
    r.autoClear = false; r.clear(true, false, false);
    // r6: in batches of <= CAP_BATCH points with a yield between: ONE render of ~36 M points (vertex buffers of the
    // temporary proxy / diet geometries uploaded in it, ~300 draws) was a 385-460 ms main-thread task (CONTRACT 11.9)
    const pts = scene.children.slice();
    let bi = 0;
    while (bi < pts.length) {
      let n = 0, bj = bi;
      for (const p of pts) p.visible = false;
      while (bj < pts.length && (bj === bi || n + pts[bj].userData.pmPts <= CAP_BATCH)) { pts[bj].visible = true; n += pts[bj].userData.pmPts; bj++; }
      r.setRenderTarget(rt);
      gpuTimed(r, 'cap', () => `batch ${bi}-${bj} of ${pts.length} pts ${n}`, () => r.render(scene, cam));
      bi = bj;
      // r6 s2: drain the GPU after every batch WITHOUT blocking (fence polled between tasks). Under GPU contention
      // (a 视频 render in another page) the next render call / the first readPixels otherwise waited for the queued
      // batches inside ONE task: 2-32 s cap:render tasks, 155-275 ms cap:read (f3/metrics.json)
      if (ctx.gpuIdle) await ctx.gpuIdle(120000);
      else if (bi < pts.length) await new Promise((res) => setTimeout(res, 0));
    }
    ms.render = Math.round(performance.now() - t0); t0 = performance.now(); pmMark('cap:read');
    const out0 = new Uint16Array(CAP_W * H * 4);
    await new Promise((res) => setTimeout(res, 0));   // two ~290 MB allocations in separate tasks
    const out1 = new Uint16Array(CAP_W * H * 4);
    // r5: asynchronous readback (a synchronous one waits for every queued GPU job in one task). r6: in bands of
    // CAP_ROWS rows (one read of ~300 MB copied into JS in a single ~300 ms task)
    if (r.readRenderTargetPixelsAsync) {
      for (const [out, ti] of [[out0, 0], [out1, 1]]) {
        for (let y = 0; y < H; y += CAP_ROWS) {
          const h = Math.min(CAP_ROWS, H - y);
          await r.readRenderTargetPixelsAsync(rt, 0, y, CAP_W, h, out.subarray(y * CAP_W * 4, (y + h) * CAP_W * 4), undefined, ti);
        }
      }
    } else {
      r.readRenderTargetPixels(rt, 0, 0, CAP_W, H, out0, undefined, 0);
      r.readRenderTargetPixels(rt, 0, 0, CAP_W, H, out1, undefined, 1);
    }
    ms.read = Math.round(performance.now() - t0); pmMark('cap:end');
    out = { out0, out1, width: CAP_W, height: H, ms, programs: mats.length, icol: icol.map(({ uuid, ...x }) => x), icolOn: CAP_ICOL, icolVc: icolVc.size };
  } finally {
    r.setRenderTarget(prevRT); r.toneMapping = prevTM; r.autoClear = prevAuto; r.shadowMap.enabled = prevShadow; r.setClearColor(prevCol, prevA);
    rt.dispose();
    for (const j of jobs) if (TEMP.has(j.mesh.geometry)) { releaseWrapper(GEO.get(j.mesh.uuid), true); GEO.delete(j.mesh.uuid); }
    void mats;   // cached (see captureMaterial)
    // capture geometries share their attributes with the live meshes: never dispose them (that would delete
    // the live GPU buffers); they are cached per mesh and reused by the next photo session instead.
    void geos;
  }
  return out;
}

/**
 * r4 video: forget the capture caches (point-cloud wrappers + capture materials / programs). The wrappers SHARE their
 * attributes with the live meshes, so they are detached first: dispose() then only frees the wrapper's own vertex
 * array objects and never the live GPU buffers. The next photo rebuilds the caches (slower first capture).
 */
export function releaseCaptureCaches() {
  for (const e of GEO.values()) releaseWrapper(e);
  GEO.clear();
  for (const e of MAT.values()) e.m.dispose();
  MAT.clear();
}

/** half float -> float lookup */
let HALF = null;
export function halfTable() {
  if (HALF) return HALF;
  HALF = new Float32Array(65536);
  for (let i = 0; i < 65536; i++) HALF[i] = THREE.DataUtils.fromHalfFloat(i);
  return HALF;
}
