// Scene voxelization for the GI probe tracer.
// Every lit mesh is rasterised (material swapped for an unlit MRT variant: albedo, emission/translucency,
// world normal) into thin orthographic slabs along X, Y and Z, 4x4 supersampled for coverage. Per-axis
// results are resolved into one volume per region: A = (albedo, opacity), N = (canonical normal, transl.),
// E = (emission at the "lamps on" reference, -). Fine (hall, 10 cm) and coarse (garden, 25 cm) volumes
// share one MRT atlas (tiles = Y layers).
import * as THREE from 'three';
import { RAIN_OCC_GLSL } from '../../rainocc.js';
import { rawMat, floatRT } from './pass.js';

const SS = 4;   // supersampling per voxel edge

const AXES = [
  { u: [0, 0, 1], v: [0, 1, 0], w: [1, 0, 0], iu: 2, iv: 1, iw: 0 },   // X slabs: image u = z, v = y
  { u: [1, 0, 0], v: [0, 0, 1], w: [0, 1, 0], iu: 0, iv: 2, iw: 1 },   // Y slabs: image u = x, v = z
  { u: [1, 0, 0], v: [0, 1, 0], w: [0, 0, 1], iu: 0, iv: 1, iw: 2 },   // Z slabs: image u = x, v = y
];

// ------------------------------------------------------------------ swap material (unlit MRT)
const SWAP_VERT_PARS = 'varying vec3 vGiWP;';
const SWAP_VERT = 'vGiWP = transpose( mat3( viewMatrix ) ) * ( mvPosition.xyz - viewMatrix[ 3 ].xyz );';
const SWAP_FRAG_PARS = /* glsl */`
varying vec3 vGiWP;
layout( location = 1 ) out highp vec4 giO1;
layout( location = 2 ) out highp vec4 giO2;
uniform vec4 giMat;     // x translucency, y wet albedo factor, z day emission (sky-scaled emitter, e.g. lit window paper):
                        //   +1 the front face emits (room-side paper), -1 the back face emits (porch-side paper)
uniform vec3 giEmis;
uniform vec4 giAxis;    // xyz: slab camera looking direction (world), w: handedness of the slab camera basis (+-1)
${RAIN_OCC_GLSL}
`;
const SWAP_FRAG_END = /* glsl */`
{
  vec3 n = cross( dFdx( vGiWP ), dFdy( vGiWP ) );
  float ln = length( n );
  n = ln > 1e-14 ? n / ln : vec3( 0.0, 1.0, 0.0 );
  // true front-face normal (front faces face the camera; a mirrored slab basis flips the winding)
  bool front = ( gl_FrontFacing ? 1.0 : - 1.0 ) * giAxis.w > 0.0;
  vec3 tn = n * ( ( dot( n, giAxis.xyz ) < 0.0 ) == front ? 1.0 : - 1.0 );
  vec3 an = abs( n );
  float dom = an.x > an.y ? ( an.x > an.z ? n.x : n.z ) : ( an.y > an.z ? n.y : n.z );
  n *= dom < 0.0 ? - 1.0 : 1.0;                     // canonical orientation (sign-free normal line)
  float expo = rainExposure( vGiWP + vec3( 0.0, 0.05, 0.0 ), 0.3 );
  vec3 alb = diffuseColor.rgb * mix( 1.0, giMat.y, expo );
  gl_FragColor = vec4( max( alb, 0.0 ), 1.0 );
  giO1 = vec4( giEmis, giMat.z * ( dot( tn, n ) >= 0.0 ? 1.0 : - 1.0 ) );   // signed: which side of the canonical normal emits
  giO2 = vec4( n * 0.5 + 0.5, giMat.x );
}
`;

const AXIS_U = { value: new THREE.Vector4(0, 0, 1, 1) };
function makeSwap(src, info, envU) {
  const m = new THREE.MeshBasicMaterial({
    color: src.color ? src.color.clone() : new THREE.Color(1, 1, 1),
    map: src.map || null, alphaMap: src.alphaMap || null,
    vertexColors: !!src.vertexColors,
    alphaTest: src.alphaTest > 0 ? Math.max(0.3, src.alphaTest) : 0,
    side: THREE.DoubleSide, fog: false, toneMapped: false, transparent: false,
  });
  const metal = src.metalness ?? 0;
  m.color.multiplyScalar(1 - 0.85 * Math.min(1, metal));
  const U = { giMat: { value: new THREE.Vector4(info.tau, info.wet, info.dayEmis || 0, 0) }, giEmis: { value: info.emis.clone() } };
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, U, { giAxis: AXIS_U, uRainOccMap: envU.uRainOccMap, uRainOccBounds: envU.uRainOccBounds, uRainOccValid: envU.uRainOccValid });
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\n' + SWAP_VERT_PARS)
      .replace('#include <project_vertex>', '#include <project_vertex>\n' + SWAP_VERT);
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\n' + SWAP_FRAG_PARS)
      .replace('#include <dithering_fragment>', SWAP_FRAG_END);
  };
  m.customProgramCacheKey = () => 'giVox1';
  return m;
}

/** decide how a source material is represented (null = not voxelized) */
function classify(m, emisBase) {
  if (!m || m.visible === false) return null;
  const lit = m.isMeshStandardMaterial || m.isMeshPhysicalMaterial || m.isMeshLambertMaterial || m.isMeshPhongMaterial || m.isMeshBasicMaterial || m.isMeshToonMaterial;
  if (!lit) return null;
  const name = (m.name || '').toLowerCase();
  if (/flame|glass|bead/.test(name)) return null;
  if (m.transparent && !(m.alphaTest > 0) && (m.opacity ?? 1) < 0.95) return null;
  if ((m.transmission ?? 0) > 0.3) return null;
  let tau = 0;
  if (/paper/.test(name) && !/plain/.test(name)) tau = 0.42;      // window paper (not books / scrolls)
  else if (/gauze|screensilk/.test(name)) tau = 0.55;
  const emis = new THREE.Color(0, 0, 0);
  if (m.emissive && !/paper|gauze/.test(name)) {
    const base = emisBase.get(m);
    const k = base !== undefined ? base : (m.emissiveIntensity ?? 1);
    if (m.emissive.r + m.emissive.g + m.emissive.b > 0.003) emis.copy(m.emissive).multiplyScalar(k);
  }
  const foliage = m.alphaTest > 0;
  const wet = foliage ? 0.85 : /metal|brass|bronze|iron|ceramic|celadon|lacquer/.test(name) ? 1.0 : 0.6;
  // the room-side window paper is rendered glowing with transmitted daylight (hall_joinery): GI treats it as a
  // daylight emitter of the same radiance so the light in the room matches what the eye sees on the paper
  // (both faces of the hall's papered fields carry it, signed by the side that faces the room, so whichever face
  // the slab rasteriser keeps, the voxel glows into the room only)
  const dayEmis = name === 'paper_window' ? (m.userData.isInteriorVariant ? 1 : -1) : 0;
  return { tau, emis, wet, dayEmis };
}

// ------------------------------------------------------------------ passes
const DOWN_FRAG = /* glsl */`
uniform sampler2D tA, tE, tN;
uniform ivec2 uTile;
layout( location = 0 ) out vec4 oA;
layout( location = 1 ) out vec4 oN;
layout( location = 2 ) out vec4 oE;
void main() {
  ivec2 p = ivec2( gl_FragCoord.xy ) - uTile;
  vec3 a = vec3( 0.0 ), e = vec3( 0.0 ), n = vec3( 0.0 ); float tau = 0.0, cnt = 0.0, de = 0.0;
  for ( int j = 0; j < ${SS}; j ++ ) for ( int i = 0; i < ${SS}; i ++ ) {
    ivec2 q = p * ${SS} + ivec2( i, j );
    vec4 sa = texelFetch( tA, q, 0 );
    if ( sa.a > 0.5 ) {
      vec4 se = texelFetch( tE, q, 0 ), sn = texelFetch( tN, q, 0 );
      cnt += 1.0; a += sa.rgb; e += se.rgb; de += se.a; tau += sn.a;
      n += sn.xyz * 2.0 - 1.0;
    }
  }
  if ( cnt < 0.5 ) { oA = vec4( 0.0 ); oN = vec4( 0.0 ); oE = vec4( 0.0 ); return; }
  float ln = length( n );
  oA = vec4( a / cnt, cnt / ${SS * SS}.0 );
  oN = vec4( ln > 1e-4 ? n / ln : vec3( 0.0 ), tau / cnt );
  oE = vec4( e / cnt, de / cnt );
}`;

function resolveFrag(v, ax) {
  // per-axis atlas tiling: [Nu, Nv, TX]
  const L = ax.map((a) => `ivec3( ${a.Nu}, ${a.Nv}, ${a.TX} )`).join(', ');
  return /* glsl */`
uniform sampler2D xA, xN, xE, yA, yN, yE, zA, zN, zE;
uniform ivec2 uOrigin;
layout( location = 0 ) out vec4 oA;
layout( location = 1 ) out vec4 oN;
layout( location = 2 ) out vec4 oE;
const ivec3 NV = ivec3( ${v.n[0]}, ${v.n[1]}, ${v.n[2]} );
const int TXV = ${v.tx};
const ivec3 LAY[ 3 ] = ivec3[]( ${L} );
ivec2 tileTexel( int axis, int s, int u, int vv ) { ivec3 l = LAY[ axis ]; return ivec2( ( s % l.z ) * l.x + u, ( s / l.z ) * l.y + vv ); }
void acc( vec4 a, vec4 n, vec4 e, inout vec4 sA, inout vec4 sN, inout vec4 sE, inout float sW, inout float op ) {
  // face-on views dominate: a lattice seen edge-on (thin bars, partial coverage) must not override the
  // paper / panel it frames, which the face-on axis sees with full coverage
  float w = a.a * a.a * a.a;
  if ( w <= 0.0 ) return;
  vec3 nn = n.xyz;
  vec3 an = abs( nn ); float dom = an.x > an.y ? ( an.x > an.z ? nn.x : nn.z ) : ( an.y > an.z ? nn.y : nn.z );
  nn *= dom < 0.0 ? - 1.0 : 1.0;
  sA.rgb += w * a.rgb; sN.xyz += w * nn; sN.w += w * n.w; sE += w * e; sW += w; op = max( op, a.a );
}
void main() {
  ivec2 l = ivec2( gl_FragCoord.xy ) - uOrigin;
  int ix = l.x % NV.x, iz = l.y % NV.z;
  int iy = ( l.y / NV.z ) * TXV + l.x / NV.x;
  if ( iy >= NV.y ) { oA = vec4( 0.0 ); oN = vec4( 0.0 ); oE = vec4( 0.0 ); return; }
  vec4 sA = vec4( 0.0 ), sN = vec4( 0.0 ), sE = vec4( 0.0 ); float sW = 0.0, op = 0.0;
  ivec2 t;
  t = tileTexel( 0, ix, iz, iy ); acc( texelFetch( xA, t, 0 ), texelFetch( xN, t, 0 ), texelFetch( xE, t, 0 ), sA, sN, sE, sW, op );
  t = tileTexel( 1, iy, ix, iz ); acc( texelFetch( yA, t, 0 ), texelFetch( yN, t, 0 ), texelFetch( yE, t, 0 ), sA, sN, sE, sW, op );
  t = tileTexel( 2, iz, ix, iy ); acc( texelFetch( zA, t, 0 ), texelFetch( zN, t, 0 ), texelFetch( zE, t, 0 ), sA, sN, sE, sW, op );
  if ( sW <= 0.0 ) { oA = vec4( 0.0 ); oN = vec4( 0.0 ); oE = vec4( 0.0 ); return; }
  vec3 n = sN.xyz / sW; float ln = length( n );
  n = ln > 1e-3 ? n / ln : vec3( 0.0 );
  vec3 an = abs( n ); float dom = an.x > an.y ? ( an.x > an.z ? n.x : n.z ) : ( an.y > an.z ? n.y : n.z );
  n *= dom < 0.0 ? - 1.0 : 1.0;
  oA = vec4( sA.rgb / sW, op );
  oN = vec4( n * 0.5 + 0.5, sN.w / sW );
  oE = sE / sW;
}`;
}

/**
 * r5: compile the swap materials for the slab renders WITHOUT blocking (core ctx.precompile). Proxies (prototype
 * views of one object per program-relevant kind: material, instancing / instance colour, morph, skinning, geometry
 * attributes) go into a temporary root so ONLY the swap programs compile — the hidden objects keep their lit
 * materials and a whole-scene compile would build fog-less variants of them that are never drawn.
 */
async function precompileSwaps(ctx, cam, target, swapped) {
  if (!ctx.precompile) return 0;
  const root = new THREE.Group(), seen = new Set();
  for (let i = 0; i < swapped.length; i += 2) {
    const o = swapped[i], g = o.geometry;
    const mats = [].concat(o.material).map((m) => m.uuid).join(',');
    const key = `${mats}|${o.isInstancedMesh ? 'I' + (o.instanceColor ? 'c' : '') + (o.morphTexture ? 'm' : '') : ''}${o.isBatchedMesh ? 'B' : ''}${o.isSkinnedMesh ? 'S' : ''}|${g ? Object.keys(g.attributes).sort().join(',') + '|' + Object.keys(g.morphAttributes || {}).join(',') : ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const p = Object.create(o);
    p.children = []; p.parent = null;
    root.children.push(p);
  }
  return ctx.precompile(root, cam, { target, scene: ctx.scene });
}

/**
 * Voxelize the scene. Returns { atlas (MRT: A, N, E), stats }.
 * bk: { yield, idle } (r5: non-blocking bake helpers; a plain function = old yield callback).
 */
export async function voxelize(ctx, cfg, runner, bk) {
  if (typeof bk === 'function') bk = { yield: bk, idle: bk };
  const { renderer, scene } = ctx;
  const t0 = performance.now();
  const envU = ctx.env.uniforms;
  const emisBase = new Map();
  for (const e of ctx.lights.emissives) if (e.mode !== 'always') emisBase.set(e.m, Math.max(e.base, e.dayI ?? 0));

  // ---- swap materials / hide everything that is not voxelized
  const cache = new Map();
  const swapped = [], hidden = [], hooks = [];
  const swapFor = (m) => {
    let s = cache.get(m.uuid);
    if (s === undefined) { const info = classify(m, emisBase); s = info ? makeSwap(m, info, envU) : null; cache.set(m.uuid, s); }
    return s;
  };
  const sphere = new THREE.Sphere();
  scene.updateMatrixWorld(true);
  scene.traverseVisible((o) => {
    if (o === scene) return;
    if (o.isPoints || o.isLine || o.isSprite) { o.visible = false; hidden.push(o); return; }
    if (!o.isMesh) return;
    if (o === ctx.env.sky) { o.visible = false; hidden.push(o); return; }
    let ok = true;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    const subs = mats.map((m) => swapFor(m));
    if (subs.every((s) => !s)) ok = false;
    if (ok && o.geometry) {
      if (!o.geometry.boundingSphere) o.geometry.computeBoundingSphere();
      sphere.copy(o.geometry.boundingSphere).applyMatrix4(o.matrixWorld);
      if (!o.isInstancedMesh && sphere.radius < 0.025) ok = false;
    }
    if (!ok) { o.visible = false; hidden.push(o); return; }
    swapped.push(o, o.material);
    o.material = Array.isArray(o.material) ? subs.map((s) => s || INVISIBLE) : subs[0];
    if (o.onBeforeRender !== THREE.Object3D.prototype.onBeforeRender) { hooks.push(o, o.onBeforeRender); o.onBeforeRender = NOOP; }
  });
  // still water: dark, nearly black diffuse surface at the pond level (the pond floor is not seen through it)
  const L = ctx.layout;
  let water = null;
  if (L.POND) {
    const shape = new THREE.Shape(L.POND.map(([x, z]) => new THREE.Vector2(x, -z)));
    const g = new THREE.ShapeGeometry(shape, 1); g.rotateX(-Math.PI / 2); g.translate(0, L.WATER_Y ?? -0.55, 0);
    water = new THREE.Mesh(g, makeSwap({ color: new THREE.Color(0.035, 0.04, 0.04) }, { tau: 0, wet: 1, emis: new THREE.Color(0, 0, 0) }, envU));
    water.matrixAutoUpdate = false; water.updateMatrixWorld(true);
    scene.add(water);
  }
  const prevBg = scene.background, prevFog = scene.fog, prevOv = scene.overrideMaterial, prevAuto = scene.matrixWorldAutoUpdate;
  const prevShadowAuto = renderer.shadowMap.autoUpdate;
  scene.background = null; scene.fog = null; scene.overrideMaterial = null; scene.matrixWorldAutoUpdate = false;
  renderer.shadowMap.autoUpdate = false;
  const prevClear = renderer.getClearColor(new THREE.Color()), prevAlpha = renderer.getClearAlpha();

  const atlas = floatRT(cfg.atlasW, cfg.atlasH, { count: 3 });
  const cam = new THREE.OrthographicCamera(0, 1, 1, 0, 0.1, 1);
  cam.matrixAutoUpdate = false; cam.matrixWorldAutoUpdate = false;
  const downMat = rawMat(DOWN_FRAG, { tA: { value: null }, tE: { value: null }, tN: { value: null }, uTile: { value: new THREE.Vector2() } });
  let slabs = 0;
  const prof = [];
  const info = renderer.info.render;
  // r5 (reqs#5): the old timing fence read this HALF_FLOAT atlas into a Float32Array (GL_INVALID_OPERATION, 8x per
  // load, and a synchronous stall). Now: an asynchronous GPU fence (core ctx.gpuIdle), which also yields the main
  // thread; slab submission is time-budgeted (~25 ms of CPU per task) with the GPU queue drained in between.
  const sync = () => bk.idle();
  let tTask = performance.now();
  const budget = async () => { if (performance.now() - tTask > 25) { await bk.idle(); tTask = performance.now(); } };
  let swapsReady = false;
  const pst = { swapPrograms: 0, passPrograms: 0, prepMs: 0 };
  try {
    for (const v of [cfg.fine, cfg.coarse]) {
      const axLay = [];
      const axRT = [];
      let maxW = 0, maxH = 0;
      for (const A of AXES) {
        const Nu = v.n[A.iu], Nv = v.n[A.iv], Nw = v.n[A.iw];
        const TX = Math.ceil(Math.sqrt(Nw * Nv / Nu)), TY = Math.ceil(Nw / TX);
        axLay.push({ Nu, Nv, Nw, TX, TY });
        axRT.push(floatRT(TX * Nu, TY * Nv, { count: 3 }));
        maxW = Math.max(maxW, Nu * SS); maxH = Math.max(maxH, Nv * SS);
      }
      const slab = floatRT(maxW, maxH, { count: 3, depth: true });
      downMat.uniforms.tA.value = slab.textures[0]; downMat.uniforms.tE.value = slab.textures[1]; downMat.uniforms.tN.value = slab.textures[2];
      if (!swapsReady) {
        // r5: every program of the bake compiles in parallel, off the main thread, before the first slab render
        swapsReady = true;
        const tp = performance.now();
        pst.swapPrograms = await precompileSwaps(ctx, cam, slab, swapped);
        pst.passPrograms = await runner.prep(downMat, axRT[0]);
        pst.prepMs = Math.round(performance.now() - tp);
      }
      for (let a = 0; a < 3; a++) {
        await sync();
        tTask = performance.now();
        const ta = performance.now(), c0 = info.calls, t0r = info.triangles;
        const A = AXES[a], lay = axLay[a];
        {
          const cu = new THREE.Vector3(...A.u).cross(new THREE.Vector3(...A.v));
          AXIS_U.value.set(A.w[0], A.w[1], A.w[2], cu.dot(new THREE.Vector3(-A.w[0], -A.w[1], -A.w[2])) >= 0 ? 1 : -1);
        }
        const margin = 1.0;
        const o = [v.min[0] - A.w[0] * margin, v.min[1] - A.w[1] * margin, v.min[2] - A.w[2] * margin];
        cam.matrixWorld.set(
          A.u[0], A.v[0], -A.w[0], o[0],
          A.u[1], A.v[1], -A.w[1], o[1],
          A.u[2], A.v[2], -A.w[2], o[2],
          0, 0, 0, 1);
        cam.matrixWorldInverse.copy(cam.matrixWorld).invert();
        cam.left = 0; cam.right = lay.Nu * v.h; cam.bottom = 0; cam.top = lay.Nv * v.h;
        const W = lay.Nu * SS, H = lay.Nv * SS;
        for (let s = 0; s < lay.Nw; s++) {
          // slabs overlap by 15 %: sheets lying exactly on a voxel boundary (window paper, panels on the
          // 10 cm grid) are captured by both neighbours instead of slipping between them
          cam.near = margin + (s - 0.15) * v.h; cam.far = margin + (s + 1.15) * v.h;
          cam.updateProjectionMatrix();
          slab.viewport.set(0, 0, W, H); slab.scissor.set(0, 0, W, H); slab.scissorTest = true;
          renderer.setRenderTarget(slab);
          renderer.setClearColor(0x000000, 0);
          renderer.clear(true, true, false);
          renderer.render(scene, cam);
          const tx = (s % lay.TX) * lay.Nu, ty = Math.floor(s / lay.TX) * lay.Nv;
          downMat.uniforms.uTile.value.set(tx, ty);
          runner.run(downMat, axRT[a], 0, [tx, ty, lay.Nu, lay.Nv]);
          slabs++;
          await budget();
        }
        await sync();
        prof.push(`${v.name}${'xyz'[a]}:${Math.round(performance.now() - ta)}ms/${info.calls - c0}dc/${Math.round((info.triangles - t0r) / 1e6)}Mt`);
      }
      slab.dispose();
      const rm = rawMat(resolveFrag(v, axLay), {
        xA: { value: axRT[0].textures[0] }, xN: { value: axRT[0].textures[1] }, xE: { value: axRT[0].textures[2] },
        yA: { value: axRT[1].textures[0] }, yN: { value: axRT[1].textures[1] }, yE: { value: axRT[1].textures[2] },
        zA: { value: axRT[2].textures[0] }, zN: { value: axRT[2].textures[1] }, zE: { value: axRT[2].textures[2] },
        uOrigin: { value: new THREE.Vector2(v.ax, v.ay) },
      });
      pst.passPrograms += await runner.prep(rm, atlas);
      runner.run(rm, atlas, 0, [v.ax, v.ay, v.atlasW, v.atlasH]);
      rm.dispose();
      for (const rt of axRT) rt.dispose();
    }
  } finally {
    for (let i = 0; i < swapped.length; i += 2) swapped[i].material = swapped[i + 1];
    for (const o of hidden) o.visible = true;
    for (let i = 0; i < hooks.length; i += 2) hooks[i].onBeforeRender = hooks[i + 1];
    if (water) { scene.remove(water); water.geometry.dispose(); water.material.dispose(); }
    scene.background = prevBg; scene.fog = prevFog; scene.overrideMaterial = prevOv; scene.matrixWorldAutoUpdate = prevAuto;
    renderer.shadowMap.autoUpdate = prevShadowAuto;
    renderer.setClearColor(prevClear, prevAlpha);
    renderer.setRenderTarget(null);
    for (const m of cache.values()) if (m) m.dispose();
    downMat.dispose();
  }
  return { atlas, stats: { prof, slabs, meshes: swapped.length / 2, materials: cache.size, ms: Math.round(performance.now() - t0), ...pst } };
}

const NOOP = () => {};
const INVISIBLE = new THREE.MeshBasicMaterial({ visible: false });
