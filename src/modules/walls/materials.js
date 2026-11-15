// Module-specific materials for walls (all PBR MeshStandardMaterial; outdoor ones rain-wet patched).
// Program economy (CONTRACT §10): every distinct shader configuration costs a program. Materials that share
// a factory below share ONE program (only their textures differ):
//   plaster  : garden walls, lattices, gables, ridges, borrowed-town walls / dark parts (vertex colour)
//   tile     : coping lanes, pavilion + hood roofs, town tile lanes (tileV)  |  textured town slopes (tileFar)
//   brick    : 砖细 dressed brick, inscribed signs atlas, pavilion 方砖 floor, 望砖 boards
//   wood     : exterior wood (benches, door, iron fittings as dark tint, town timber, pagoda)
//   glow     : lattice-window paper (lit at night) + lantern silk (atlas, vertex-colour emissive mask)
// + library shared: brick_grey (plinth), stone_granite, stone_bluestone, wood_frame.
//
// Vertex-colour conventions (decoded in the patches):
//   plaster: (r, g) = tint with warm shift, b = streak strength (0 none … 1 heavy) for walls outside the garden
//   tile   : (r, g) = tint with warm shift, b = moss affinity
//   glow   : (r, g) = tint, r > 0.6 enables emission, b = emission gain (×2.5)
import * as THREE from 'three';
import { RAIN_OCC_GLSL } from '../../core/rainocc.js';
import { ensureFonts, makeTileTextures, makeFarRoofTextures, makeDressedBrickTextures, makeCorbelTextures, makeSignsAtlas, makeWangzhuan, makeSquareTiles, makeGlowAtlas } from './textures.js';

export async function makeMaterials(ctx, opts = {}) {
  const { mats } = ctx;
  await ensureFonts();
  const up = (m, o) => { try { return mats.upgrade ? mats.upgrade(m, o) || m : m; } catch (e) { console.warn('[walls] upgrade failed', m.name, e); return m; } };
  const wet = (m, o = {}) => { try { return mats.applyWetness(m, { exposure: 'auto', ...o }) || m; } catch (e) { console.warn('[walls] applyWetness failed', e); return m; } };
  const std = (o) => new THREE.MeshStandardMaterial(o);
  const tt = {}; let tl = performance.now(); const lapT = (k) => { tt[k] = Math.round(performance.now() - tl); tl = performance.now(); };

  // r5 (core 11.9): one main-thread task per CPU texture (they were one ~0.5 s stretch)
  const Y = typeof ctx.yield === 'function' ? () => ctx.yield() : async () => {};
  const T = {};
  T.tile = makeTileTextures(ctx); lapT('tile'); await Y();
  T.far = makeFarRoofTextures(ctx); lapT('far');
  T.brick = makeDressedBrickTextures(ctx, 7); lapT('brick'); await Y();
  T.corbel = makeCorbelTextures(ctx); lapT('corbel'); await Y();
  T.signs = makeSignsAtlas(ctx, T.brick); lapT('signs'); await Y();
  T.wz = makeWangzhuan(ctx); lapT('wz');
  T.sq = makeSquareTiles(ctx); lapT('sq'); await Y();
  T.glow = makeGlowAtlas(ctx); lapT('glow'); await Y();

  const M = {};
  // r5 (art#3): shared tuning uniforms. ?wallsHaze=start,rate,max and ?wallsTown=plasterK,roofK,stain,foot for A/B
  const pv = (k, n) => { const q = (ctx.params.get(k) || '').split(',').map(Number); return q.length >= n && q.every((x) => Number.isFinite(x)) ? q : null; };
  const hz = pv('wallsHaze', 3); if (hz) HAZE_U.value.set(hz[0], hz[1], hz[2], 0);
  const tw = pv('wallsTown', 4); if (tw) TOWN_U.value.set(tw[0], tw[1], tw[2], tw[3]);
  if (ctx.registry) ctx.registry.walls = Object.assign(ctx.registry.walls || {}, { haze: HAZE_U.value, town: TOWN_U.value });
  // ---------------- plaster family (library plaster_white + vertex colours + weathering + far haze)
  // r3: the library's rising-damp / algae / efflorescence band starts at the plinth cap (garden plinths 0.46-0.5 m)
  // r3b: algae / damp band kept low (0.3 m above the cap); the library run-off streaks are OFF on this clone (they
  // read the coping's rain-occlusion texels as evenly spaced hard-bottomed rectangles; my own streak / drip system
  // below covers run-off); cavity dirt OFF too (the plaster height map turns it into a row of regular dark
  // rectangles at 1-3 m: shots/r3/walls/b/it1/wallBase vs ab_nogrime); tighter arris radius (lattice bars 3.3 cm)
  // r5 (arch#1): lime plaster arrises are soft but never chipped (chip only on granite and brick)
  M.drips = { value: new Array(8).fill(0).map(() => new THREE.Vector4(0, 0, -100, 0)) };
  envU = ctx.env.uniforms;
  const mkPlaster = (edge, kind = 0) => {   // kind: 0 wall plaster, 1 lattice strips (no wall-scale cracks / repairs)
    const m = mats.clone('plaster_white', { vertexColors: true, userData: { groundY: 0.44, algaeHeight: 0.3, algaeStrength: 0.85,
      grime: { streak: 0, splash: 0.75, cavity: 0, moss: 0.5 }, edge } });
    patchPlaster(m, M.drips, { value: kind });
    // r3b: library GRIME off on the garden plaster: its splash / moss / cavity read the coping's rain-occlusion texels
    // (cover tiles every 0.2 m project past the 9-16 cm sample points) and paint evenly spaced bands 0.5-1.2 m up the
    // wall (shots/r3/walls/b/it2/wallBase vs ab_nogrime). My patch carries splash / damp / algae / streaks itself.
    up(m, { grime: false });
    return m;
  };
  M.plaster = mkPlaster({ r: 0.0065, chip: 0, wear: 0.2, hand: 0.25, dirtR: 0.04 });
  // r5 (arch#1 / detail#15): 漏窗 lattice strips = their own clone (same program, uniforms only): 3 mm soft arrises,
  // no chips / wear, crease dirt in the inner corners where the strips meet
  M.lattice = mkPlaster({ r: 0.003, chip: 0, wear: 0, dirt: 0.5 }, 1);
  // ---------------- library shared
  M.plinth = mats.clone('brick_grey', { userData: { groundY: -0.12, grime: { streak: 0 } } });   // r3: green-black splash band ~0-0.33 m, cleaner top courses
  // r3b: own clone (same program): more wind-blown litter collects against the 半亭 base, the gate sill and the step,
  // stronger splash / moss in the joints at ground level
  M.granite = mats.clone('stone_granite', { userData: { grime: { preset: 'paving', litter: 1.0, density: 1.6, splash: 1.0, moss: 0.85, cavity: 0.8 },
    edge: { preset: 'granite', chip: 0.28, r: 0.012 } } });   // fewer chips: the full preset read as a dotted seam on the curbs
  M.bluestone = mats.get('stone_bluestone');
  M.woodFrame = mats.get('wood_frame');
  // ---------------- wood family
  M.woodExt = mats.clone('wood_exterior', { vertexColors: true });
  addHaze(M.woodExt, 'wood');
  // ---------------- tile family
  const tileMat = (tx, name) => {
    const m = wet(std({ name, map: tx.map, normalMap: tx.normalMap, roughnessMap: tx.roughnessMap, roughness: 1, metalness: 0, color: 0xffffff, vertexColors: true }), { porosity: 0.72, wetRough: 0.42 });
    patchTile(m); return m;
  };
  M.tileV = tileMat(T.tile, 'walls_tile');
  M.tileFar = tileMat(T.far, 'walls_tile_far');
  // r3b: coping / pavilion / near-town tiles: world micro-detail + chipped, eased tile arrises (geometry from mats.edges)
  up(M.tileV, { detail: 'roof', edge: { preset: 'roof', r: 0.0035, chip: 0.7, wear: 0.2 } });
  // ---------------- brick family
  // r5 (arch#9): rubbed 水磨 brick is dense: wet porosity 0.42 (library default 0.5) so the rain does not take it to slate
  const brickMat = (tx, name, ns = 0.8, por = 0.5) => {
    const m = wet(std({ name, map: tx.map, normalMap: tx.normalMap, roughnessMap: tx.roughnessMap, roughness: 1, metalness: 0, color: 0xffffff }), { porosity: por });
    m.normalScale = new THREE.Vector2(ns, ns);
    patchBrick(m, M.drips); return m;
  };
  M.dressed = brickMat(T.brick, 'walls_dressed_brick', 0.8, 0.42);
  // r5 (detail#15): the 飞砖 corbel courses under the copings (own texture: staggered head joints per course; same program)
  M.corbel = brickMat(T.corbel, 'walls_dressed_brick_corbel', 0.8, 0.42);
  M.signs = brickMat(T.signs, 'walls_signs', 1, 0.42);
  M.wangzhuan = brickMat(T.wz, 'walls_wangzhuan', 1);
  M.floor = brickMat(T.sq, 'walls_square_tiles', 1);
  // r3b: 砖细 family = ONE program: micro-detail, POM on the lime joints (height in roughnessMap.a), soft chipped arrises,
  // crease dirt, splash / cavity grime (no library streak: see plaster)
  const BRICK_UP = { detail: 'brick', pom: { depth: 0.0022, layers: 20, fade: 7 }, edge: { preset: 'brick', r: 0.005, chip: 0.45 }, grime: { preset: 'wall', streak: 0, moss: 0.45 } };
  for (const m of [M.dressed, M.corbel, M.signs, M.wangzhuan]) up(m, BRICK_UP);
  // pavilion 方砖 floor: walked paving (litter blown in from the garden, nosing wear on the step edge)
  up(M.floor, { detail: 'tile', pom: { depth: 0.003, layers: 16, fade: 6 }, edge: { preset: 'tile', r: 0.006, nose: 1.2 }, grime: { preset: 'paving', streak: 0, density: 0.6 } });
  // ---------------- glow (lattice paper + lantern silk), emissive at night
  M.glow = std({ name: 'walls_glow_silk_paper', map: T.glow.map, emissiveMap: T.glow.emissive, roughness: 0.82, metalness: 0, color: 0xffffff, vertexColors: true, side: THREE.FrontSide });
  patchGlow(M.glow);
  // r3b: silk / paper shells transmit the sky by day (closed lantern shell: shell:true keeps the lamp from doubling the
  // emissive glow at night); name matches /silk|paper/ so fx gi skips its deep-interior assist
  // r5 (art#11): softer knee on the direct transmission (cap 2 -> 1.1): the silk keeps its amber gradient and ribs
  up(M.glow, { sss: { mode: 'sheet', shell: true, color: 0xffe2b8, strength: 0.5, back: 0.6, cap: 1.1 } });
  M.glow.userData.translucency = 0.5;
  ctx.lights.addEmissive(M.glow, { color: 0xffb46a, intensity: 1.0, flicker: 0.1 });
  lapT('mats');
  M.gateU = GATE_U;
  M.signRects = T.signs.rects;
  M.glowCells = T.glow.cells;
  if (ctx.params.has('wallsDebug')) console.log('[walls] tex ms ' + JSON.stringify(tt));
  return { M, T };
}

let envU = null;
const defOBC = THREE.Material.prototype.onBeforeCompile, defKey = THREE.Material.prototype.customProgramCacheKey;
/** chain an onBeforeCompile after the existing one (library patches stay intact) */
function chain(m, key, fn) {
  const prev = m.onBeforeCompile, prevKey = m.customProgramCacheKey;
  m.onBeforeCompile = function (shader, r) {
    if (prev && prev !== defOBC) prev.call(this, shader, r);
    fn(shader);
  };
  m.customProgramCacheKey = function () { return (prevKey && prevKey !== defKey ? prevKey.call(this) : '') + '|' + key; };
  m.needsUpdate = true;
}

// extra aerial perspective for everything outside the garden walls (drizzle haze thickens with distance).
// r5 (art#3): the constants are a SHARED uniform (start m, rate 1/m, max; w unused) exposed as
// ctx.registry.walls.haze, so photo mode can follow them; the height fog does most of the work now (max 0.82 -> 0.3,
// start 22 -> 40 m, rate 0.0062 -> 0.005: the near town keeps its dark wet value instead of a pale haze-tinted one)
const HAZE_U = { value: new THREE.Vector4(40.0, 0.005, 0.3, 0.0) };
// r5 (art#3): borrowed-town value (outside the garden rectangle only): x = plaster albedo factor, y = roof albedo factor,
// z = rain-stain strength, w = dark wet base strength
const TOWN_U = { value: new THREE.Vector4(0.62, 0.7, 1.3, 1.2) };
const HAZE = /* glsl */`
#ifdef USE_FOG
  {
    float wOut = max( abs( vFogWorldPos.x ) - 28.7, abs( vFogWorldPos.z ) - 22.7 );
    float wHzM = smoothstep( 0.5, 7.0, wOut );
    float wD = length( vFogWorldPos - cameraPosition );
    float wHz = ( 1.0 - exp( - max( wD - uWHaze.x, 0.0 ) * uWHaze.y ) ) * uWHaze.z * wHzM;
    gl_FragColor.rgb = mix( gl_FragColor.rgb, fogColor * vec3( 0.95, 0.985, 1.05 ), wHz );
  }
#endif
#include <fog_fragment>`;
function hazeFS(fs, shader) {
  if (shader) shader.uniforms.uWHaze = HAZE_U;
  return fs.replace('#include <fog_pars_fragment>', '#include <fog_pars_fragment>\nuniform vec4 uWHaze;').replace('#include <fog_fragment>', HAZE);
}
function addHaze(m, tag) { chain(m, 'wallsHaze_' + tag, (shader) => { shader.fragmentShader = hazeFS(shader.fragmentShader, shader); }); }

// own world position / normal reconstruction (independent of the library's internal names)
const WPOS = /* glsl */`
      vec3 wp = transpose( mat3( viewMatrix ) ) * ( - vViewPosition - viewMatrix[ 3 ].xyz );
      vec3 wn = normalize( ( vec4( normalize( vNormal ), 0.0 ) * viewMatrix ).xyz );
      #ifdef DOUBLE_SIDED
        wn *= gl_FrontFacing ? 1.0 : - 1.0;
      #endif
`;
// rain-occlusion lookup (officially pasteable: the library de-duplicates the uniform declarations)
const OCC = RAIN_OCC_GLSL.replace(/rainOccHeight/g, 'wallsOccHeight').replace(/rainExposure/g, 'wallsExposure');
// value noise for my own patches when the library helpers are not present
const VN = /* glsl */`
float wH( vec2 p ) { vec3 p3 = fract( vec3( p.xyx ) * 0.1031 ); p3 += dot( p3, p3.yzx + 33.33 ); return fract( ( p3.x + p3.y ) * p3.z ); }
float wVN( vec2 p ) { vec2 i = floor( p ), f = fract( p ); vec2 u = f * f * ( 3.0 - 2.0 * f );
  return mix( mix( wH( i ), wH( i + vec2( 1.0, 0.0 ) ), u.x ), mix( wH( i + vec2( 0.0, 1.0 ) ), wH( i + vec2( 1.0, 1.0 ) ), u.x ), u.y ); }
`;

// r5 (art#14 / detail#25): crack origins at the openings (x, z, y, code): code mod 8 = direction (0..3 diagonal: +1 =
// toward +along (+x / +z), +2 = upward; 4 = straight up, 5 = straight down), floor(code / 8) = length in cm. Filled by
// walls.js from the opening outlines.
export const CRACK_U = { value: new Array(16).fill(0).map(() => new THREE.Vector4(0, 0, -100, 0)) };
// Lime render cracks the way it really cracks: a few OPEN, meandering, tapering hairlines (0.2-1.1 mm) — diagonals from
// opening corners, settlement cracks rising from the plinth or dropping from the coping, fine crazing only in small
// patches at the foot / under the coping (single Voronoi edges, never closed cells). Returns coverage 0..1.
const CRACK_GLSL = /* glsl */`
float wLine( float q, float w, float fw ) { float a = max( w, 0.5 * fw ); return ( 1.0 - smoothstep( a - 0.5 * fw, a + 0.5 * fw, abs( q ) ) ) * min( 1.0, w / a ); }
float wallsCracks( vec3 wp, vec2 tg, float dt, float fw ) {
  float ck = 0.0;
  // fixed wall frame (the same on both faces): along = +x or +z
  float sg = abs( tg.x ) > abs( tg.y ) ? sign( tg.x ) : sign( tg.y );
  vec2 tw = tg * sg, nw = vec2( tw.y, - tw.x );
  float al = dot( wp.xz, tw ), fc = floor( dot( wp.xz, nw ) * 2.0 );
  // 1. opening corners
  for ( int i = 0; i < 16; i ++ ) {
    vec4 o = uWCO[ i ];
    if ( o.z < - 50.0 ) continue;
    vec2 d2 = wp.xz - o.xy;
    if ( abs( dot( d2, nw ) ) > 0.4 ) continue;
    float code = mod( o.w, 8.0 ), L = floor( o.w / 8.0 ) * 0.01;
    vec2 D = code > 4.5 ? vec2( 0.0, - 1.0 ) : code > 3.5 ? vec2( 0.0, 1.0 ) : normalize( vec2( mod( code, 2.0 ) > 0.5 ? 0.8 : - 0.8, code > 1.5 ? 1.0 : - 1.0 ) );
    vec2 p = vec2( dot( d2, tw ), wp.y - o.z );
    float t = dot( p, D ), q = dot( p, vec2( - D.y, D.x ) );
    if ( t < - 0.01 || t > L * 1.05 ) continue;
    float s = float( i ) * 7.13;
    float m = 0.03 * ( wVN( vec2( t * 4.5, s ) ) - 0.5 ) + 0.009 * ( wVN( vec2( t * 21.0, s + 3.0 ) ) - 0.5 );
    float k = clamp( t / L, 0.0, 1.0 );
    ck = max( ck, wLine( q - m, 0.00095 * pow( 1.0 - k, 0.6 ) + 0.00018, fw ) * step( 0.0, t ) );
    // one side branch from 35-60 % of the length, 25-35 deg off, a third as long
    float tb = L * ( 0.35 + 0.25 * wH( vec2( s, 1.3 ) ) ), ang = ( wH( vec2( s, 2.9 ) ) > 0.5 ? 1.0 : - 1.0 ) * ( 0.45 + 0.15 * wH( vec2( s, 4.4 ) ) );
    vec2 pb = vec2( t - tb, q - m );
    vec2 Db = vec2( cos( ang ), sin( ang ) );
    float tt = dot( pb, Db ), qq = dot( pb, vec2( - Db.y, Db.x ) ) - 0.01 * ( wVN( vec2( tt * 18.0, s + 9.0 ) ) - 0.5 );
    float Lb = L * 0.33;
    if ( tt > 0.0 && tt < Lb ) ck = max( ck, wLine( qq, 0.0006 * pow( 1.0 - tt / Lb, 0.7 ) + 0.00012, fw ) );
    // spalled lime at the very corner
    ck = max( ck, 0.6 * ( 1.0 - smoothstep( 0.008, 0.026, length( p ) ) ) * smoothstep( 0.45, 0.6, wVN( p * 140.0 + s ) ) );
  }
  // 2. settlement cracks: some 6.3 m bays have one rising from the plinth cap, others one dropping from the coping
  {
    float cw = 6.3, ci = floor( al / cw );
    float h = wH( vec2( ci, 4.7 + fc ) );
    float x0 = ( ci + 0.15 + 0.7 * wH( vec2( ci, 8.1 + fc ) ) ) * cw;
    float Lv = 0.45 + 1.0 * wH( vec2( ci, 2.2 + fc ) );
    float t = h < 0.4 ? wp.y - 0.5 : ( h < 0.62 && dt > 0.0 ? dt - 0.05 : - 1.0 );
    if ( t > 0.0 && t < Lv ) {
      float m = 0.035 * ( wVN( vec2( t * 3.0, ci + fc ) ) - 0.5 ) + 0.01 * ( wVN( vec2( t * 16.0, ci + 5.0 ) ) - 0.5 ) + 0.07 * t * ( wH( vec2( ci, 6.6 ) ) - 0.5 );
      ck = max( ck, wLine( al - x0 - m, 0.0014 * pow( 1.0 - t / Lv, 0.7 ) + 0.00015, fw ) );
    }
  }
  // 3. fine crazing, only in small patches at the wall foot and right under the coping: single warped Voronoi edges
  {
    float zone = ( 1.0 - smoothstep( 0.9, 1.25, wp.y ) ) + ( dt > 0.0 ? 1.0 - smoothstep( 0.25, 0.55, dt ) : 0.0 );
    float pm = smoothstep( 0.74, 0.86, wVN( vec2( al, wp.y ) * 1.7 + vec2( 2.0, fc ) ) ) * min( zone, 1.0 );
    if ( pm > 0.01 ) {
      vec2 cq = vec2( al, wp.y ) * 10.0;
      cq += 0.45 * vec2( wVN( cq * 0.3 ), wVN( cq * 0.3 + 5.0 ) );
      vec2 ci = floor( cq ), cf = fract( cq );
      float d1 = 8.0, d2 = 8.0; vec2 i1 = vec2( 0.0 ), i2 = vec2( 0.0 );
      for ( int j = - 1; j <= 1; j ++ ) for ( int i = - 1; i <= 1; i ++ ) {
        vec2 g = vec2( float( i ), float( j ) );
        vec2 rr = g + vec2( wH( ci + g ), wH( ci + g + 17.31 ) ) - cf;
        float dd = dot( rr, rr );
        if ( dd < d1 ) { d2 = d1; i2 = i1; d1 = dd; i1 = ci + g; } else if ( dd < d2 ) { d2 = dd; i2 = ci + g; }
      }
      float e = ( sqrt( d2 ) - sqrt( d1 ) ) * 0.05;          // ~ metres to the shared edge
      float keep = step( 0.62, wH( min( i1, i2 ) * 1.37 + max( i1, i2 ) * 0.61 ) );
      ck = max( ck, wLine( e, 0.00028, fw ) * keep * pm );
    }
  }
  return ck;
}
`;
function patchPlaster(m, drips, kind) {
  chain(m, 'wallsPlaster5', (shader) => {
    shader.uniforms.uWDrip = drips; shader.uniforms.uWTown = TOWN_U; shader.uniforms.uWCO = CRACK_U; shader.uniforms.uWKind = kind;
    if (envU) { shader.uniforms.uRainOccMap = envU.uRainOccMap; shader.uniforms.uRainOccBounds = envU.uRainOccBounds; shader.uniforms.uRainOccValid = envU.uRainOccValid; }
    let fs = shader.fragmentShader;
    fs = fs.replace('#include <common>', '#include <common>\nuniform vec4 uWDrip[ 8 ];\nuniform vec4 uWTown;\nuniform vec4 uWCO[ 16 ];\nuniform float uWKind;\n' + VN + OCC + CRACK_GLSL);
    fs = fs.replace('#include <color_fragment>', /* glsl */`
      // soften the library's hard-edged repair / stain patches before tinting
      diffuseColor.rgb = mix( vec3( 0.66, 0.655, 0.625 ), diffuseColor.rgb, 0.62 );
      #if defined( USE_COLOR )
        // b <= 1: streak strength; b in (1, 2]: green algae amount (lattice ledges, lower bars, wall foot) + streak 0.6
        float wAlg = clamp( vColor.b - 1.0, 0.0, 1.0 );
        float wSt = vColor.b > 1.0 ? 0.6 : vColor.b;
        diffuseColor.rgb *= vec3( vColor.r, vColor.g, max( 0.0, 2.0 * vColor.g - vColor.r ) );
      #else
        float wSt = 0.0, wAlg = 0.0;
      #endif
      {
        ${WPOS}
        float vert = 1.0 - smoothstep( 0.5, 0.85, abs( wn.y ) );
        vec2 tg = normalize( vec2( - wn.z, wn.x ) + vec2( 1e-4, 0.0 ) );
        float hc = dot( wp.xz, tg );
        float b1 = wVN( vec2( hc * 0.35, wp.y * 0.45 ) ), b2 = wVN( vec2( hc * 1.3 + 7.0, wp.y * 1.1 ) );
        diffuseColor.rgb *= 0.91 + 0.1 * b1 + 0.05 * b2;
        // streaks: under copings / roofs (rain-occlusion height just outside the face), under sills, and town eaves
        float occH = wallsOccHeight( wp.xz + wn.xz * 0.1 );
        float dt = occH - wp.y;
        float under = step( - 50.0, occH ) * step( 0.0, dt ) * ( 1.0 - smoothstep( 0.1, 2.4, dt ) );
        // r5 (arch#6): a deep eave / roof (听松半亭, the door hood) keeps the rain off the wall below it: no run-off
        // streaks or grimy drip lip where the rain-occlusion map is still covered 0.7 m out from the face (a coping
        // overhangs ~0.16 m, an eave ~1 m); the damp / splash band at the foot stays
        float occH2 = wallsOccHeight( wp.xz + wn.xz * 0.7 );
        float shelter = step( - 50.0, occH2 ) * smoothstep( 0.05, 0.4, occH2 - wp.y );
        under *= 1.0 - shelter;
        float sn = wVN( vec2( hc * 2.6, wp.y * 0.22 ) ) * 0.45 + wVN( vec2( hc * 9.0, wp.y * 0.35 ) ) * 0.35 + wVN( vec2( hc * 23.0 + 3.0, wp.y * 0.9 ) ) * 0.2;
        float sMask = smoothstep( 0.38, 0.8, sn );
        float sill = 0.0;
        for ( int i = 0; i < 8; i ++ ) {
          vec4 w = uWDrip[ i ];
          vec2 d2 = wp.xz - w.xy;
          float along = abs( dot( d2, tg ) ), across = abs( dot( d2, vec2( tg.y, - tg.x ) ) );
          float dy = w.z - wp.y;
          // r3b: soft start under the sill (a hard step(dy) drew a ruler line under the 漏窗 frames)
          sill = max( sill, step( across, 0.35 ) * ( 1.0 - smoothstep( w.w * 0.6, w.w, along ) ) * smoothstep( - 0.04, 0.12, dy ) * ( 1.0 - smoothstep( 0.1, 1.5, dy ) ) );
        }
        // r3b: under-coping run-off is no longer a wall-wide noise curtain (it read as evenly spaced vertical lines
        // in grazing views): only the sill / town sources use it; the coping drives the per-lane streaks below
        float st = clamp( max( max( under * 0.18, sill * 0.9 ), wSt ), 0.0, 1.0 ) * mix( 0.55, 1.0, vert );
        float streak = st * sMask;
        diffuseColor.rgb = mix( diffuseColor.rgb, diffuseColor.rgb * vec3( 0.56, 0.585, 0.55 ), streak * 0.8 );
        // town walls: large patchy greying (old lime wash, repairs) — only outside the garden
        float outG = smoothstep( 0.5, 3.0, max( abs( wp.x ) - 28.7, abs( wp.z ) - 22.7 ) );
        float pg = wVN( vec2( hc * 0.45 + 11.0, wp.y * 0.5 ) );
        diffuseColor.rgb *= 1.0 - outG * 0.3 * smoothstep( 0.35, 0.8, pg );
        // r5 (art#3): the neighbours' lime is old, sooty and rain-washed grey (albedo ~0.45-0.5), never paler than the
        // garden's own white walls; the haze, not a light base tint, carries the distance
        diffuseColor.rgb *= mix( 1.0, uWTown.x, outG );
        // r3: town walls get heavier grey-green rain curtains and a dark splash / rising-damp band at the foot
        // r5: heavier (every eave / coping streams; uWTown.z), plus a broad wet curtain under the eaves
        diffuseColor.rgb = mix( diffuseColor.rgb, diffuseColor.rgb * vec3( 0.6, 0.64, 0.58 ), clamp( outG * streak * 0.55 * uWTown.z, 0.0, 0.9 ) );
        diffuseColor.rgb *= 1.0 - outG * uWTown.z * 0.16 * clamp( wSt, 0.0, 1.0 ) * ( 0.6 + 0.4 * wVN( vec2( hc * 3.3, wp.y * 0.6 ) ) );
        float foot = 1.0 - smoothstep( 0.35, 1.5 + 0.6 * b1, wp.y );
        diffuseColor.rgb *= 1.0 - outG * foot * ( 0.2 + 0.12 * b2 ) * uWTown.w * 1.4;
        // r5 (art#14 / detail#25): the closed Voronoi crack net (a stamped turtle-shell web) is gone: wallsCracks() draws
        // a few open tapering hairlines (opening corners, settlement, small crazing patches), darkening 0.13, faded out
        // beyond ~4 m and on the lattice strips (uWKind); fine grime mottling as before
        {
          float fwm = fwidth( hc ) + fwidth( wp.y );
          float cfade = ( 1.0 - smoothstep( 3.0, 4.5, length( vViewPosition ) ) ) * ( 1.0 - uWKind ) * vert;
          float ck = cfade > 0.001 ? wallsCracks( wp, tg, dt, fwm ) : 0.0;
          diffuseColor.rgb *= 1.0 - 0.13 * ck * cfade;
          float fw = ( fwidth( hc ) + fwidth( wp.y ) ) * 4.6;
          float fade = 1.0 - smoothstep( 0.05, 0.22, fw );
          float mot = wVN( vec2( hc * 26.0, wp.y * 26.0 ) ) * 0.6 + wVN( vec2( hc * 71.0 + 2.0, wp.y * 71.0 ) ) * 0.4;
          diffuseColor.rgb *= 1.0 - 0.1 * smoothstep( 0.45, 0.85, mot ) * fade * ( 0.4 + 0.6 * clamp( wSt, 0.0, 1.0 ) );
        }
        // r3b: run-off under the coping drip tiles, lane by lane (0.2 m tile pitch): only some lanes stream (clustered
        // along the wall where tiles are cracked or misaligned), each with its own length 0.25-2.5 m, width, meander,
        // a fan at the top and a ragged end; plus a soft grimy lip right under the corbels
        {
          float lc = hc / 0.2, ci = floor( lc ), cf = fract( lc );
          float cl = wVN( vec2( hc * 0.17, 1.7 ) );
          float pres = step( wH( vec2( ci, 3.1 ) ), 0.1 + 0.55 * smoothstep( 0.3, 0.8, cl ) );
          float len = 0.25 + 2.3 * pow( wH( vec2( ci, 5.7 ) ), 1.7 );
          float wdt = 0.07 + 0.2 * wH( vec2( ci, 9.2 ) );
          float ctr = 0.5 + ( wH( vec2( ci, 2.4 ) ) - 0.5 ) * 0.4 + ( wVN( vec2( ci * 3.1, wp.y * 1.7 ) ) - 0.5 ) * 0.22;
          float widen = 1.0 + 1.4 * ( 1.0 - smoothstep( 0.0, 0.45, dt ) );
          float laneM = 1.0 - smoothstep( wdt * 0.35 * widen, wdt * widen, abs( cf - ctr ) );
          float fadeL = 1.0 - smoothstep( len * 0.25, len, dt + ( wVN( vec2( hc * 7.0, wp.y * 3.0 ) ) - 0.5 ) * 0.2 );
          float tex = 0.65 + 0.35 * wVN( vec2( hc * 31.0, wp.y * 2.0 ) );
          float ds = under * pres * laneM * fadeL * vert * tex * ( 0.45 + 0.55 * wH( vec2( ci, 7.7 ) ) );
          diffuseColor.rgb = mix( diffuseColor.rgb, diffuseColor.rgb * vec3( 0.6, 0.64, 0.58 ), ds * 0.7 );
          float lipU = under * ( 1.0 - smoothstep( 0.02, 0.16 + 0.12 * b1, dt ) ) * vert;
          diffuseColor.rgb *= 1.0 - 0.14 * lipU * ( 0.6 + 0.4 * b2 );
        }
        // r3: garden walls — rising-damp / splash band above the plinth cap (0.3-0.5 m), patchy, faintly green
        {
          float inG = 1.0 - outG;
          float damp = ( 1.0 - smoothstep( 0.62, 0.98 + 0.22 * b1, wp.y ) ) * vert * inG;
          diffuseColor.rgb *= 1.0 - damp * ( 0.1 + 0.1 * b2 );
          diffuseColor.rgb = mix( diffuseColor.rgb, diffuseColor.rgb * vec3( 0.82, 0.9, 0.76 ), damp * smoothstep( 0.35, 0.75, b2 ) * 0.55 );
        }
        // faint grey-green bloom where water runs most (top of the streak zone)
        diffuseColor.rgb = mix( diffuseColor.rgb, diffuseColor.rgb * vec3( 0.78, 0.84, 0.72 ), st * ( 1.0 - sMask ) * 0.25 );
        // r3b: lived-in repairs on the garden walls — patches of newer lime (whiter / warmer, crisp trowelled edge with
        // a thin dirt line), older grey patches, and spots where the top coat flaked off to the darker 纸筋 base coat
        // (low on the wall above the damp band and just under the corbels: frost / salt), all world-anchored
        {
          float inG2 = 1.0 - outG;
          vec2 rq = vec2( hc / 1.7, wp.y / 1.25 );
          vec2 rc = floor( rq ), rf = fract( rq );
          float rh = wH( rc * 1.91 + 3.7 ), rk = wH( rc * 2.73 + 1.1 );
          vec2 rcen = vec2( 0.25 + 0.5 * wH( rc + 5.3 ), 0.25 + 0.5 * wH( rc + 8.9 ) );
          vec2 rsz = vec2( 0.12 + 0.2 * wH( rc + 2.2 ), 0.1 + 0.22 * wH( rc + 6.6 ) );
          vec2 rd = abs( rf - rcen ) - rsz;
          float warp = ( wVN( vec2( hc * 3.1, wp.y * 3.3 ) ) - 0.5 ) * 0.16 + ( wVN( vec2( hc * 9.0, wp.y * 9.0 ) ) - 0.5 ) * 0.07 + ( wVN( vec2( hc * 31.0, wp.y * 31.0 ) ) - 0.5 ) * 0.02;
          float sd = length( max( rd, 0.0 ) ) + min( max( rd.x, rd.y ), 0.0 ) - 0.08 + warp;
          float fwR = fwidth( sd ) + 1e-4;
          float lowZ = 1.0 - smoothstep( 1.4, 2.6, wp.y );
          float isP = step( rh, 0.3 * ( 0.4 + 0.6 * lowZ ) ) * inG2 * vert * ( 1.0 - uWKind );
          float pm = ( 1.0 - smoothstep( - fwR, fwR, sd ) ) * isP;
          float rim = ( 1.0 - smoothstep( 0.0, 0.012 + fwR, abs( sd ) ) ) * isP;
          // newer lime: whiter, cleaner (it has not collected the wall's grime yet); older repair: greyer, warmer
          vec3 fresh = rk > 0.45 ? vec3( 1.09, 1.085, 1.06 ) : vec3( 0.945, 0.935, 0.905 );
          float halo = ( 1.0 - smoothstep( 0.0, 0.06, sd ) ) * step( 0.0, sd ) * isP;      // feathered smear just outside
          diffuseColor.rgb *= mix( vec3( 1.0 ), fresh, halo * 0.35 );
          diffuseColor.rgb *= mix( vec3( 1.0 ), fresh * ( 0.97 + 0.06 * wVN( vec2( hc * 4.0, wp.y * 4.0 ) ) ), pm );
          diffuseColor.rgb *= 1.0 - 0.07 * rim;
          // flaked top coat: small jagged islands, crisp edges, darker warm-grey base coat + a lighter broken lip
          float fz = max( ( 1.0 - smoothstep( 0.85, 1.15, wp.y ) ) * smoothstep( 0.5, 0.62, wp.y ), step( - 50.0, occH ) * ( 1.0 - smoothstep( 0.05, 0.35, dt ) ) * step( 0.0, dt ) );
          float fn = wVN( vec2( hc * 5.5, wp.y * 7.0 ) ) * 0.6 + wVN( vec2( hc * 17.0 + 1.3, wp.y * 19.0 ) ) * 0.3 + wVN( vec2( hc * 47.0, wp.y * 47.0 ) ) * 0.1;
          float fth = 0.8 - 0.05 * fz;
          float fwF = fwidth( fn ) + 1e-4;
          float fMask = fz * inG2 * vert * step( 0.55, wVN( vec2( hc * 0.6 + 9.0, wp.y * 0.3 ) ) ) * ( 1.0 - uWKind );
          float flake = smoothstep( fth - fwF, fth + fwF, fn ) * fMask;
          float flLip = smoothstep( fth - 0.035 - fwF, fth - 0.035 + fwF, fn ) * fMask;     // broken lighter lip round it
          diffuseColor.rgb *= mix( vec3( 1.0 ), vec3( 1.03, 1.03, 1.02 ), clamp( flLip - flake, 0.0, 1.0 ) * 0.8 );
          diffuseColor.rgb = mix( diffuseColor.rgb, diffuseColor.rgb * vec3( 0.84, 0.82, 0.77 ), flake );
        }
        // r3: green algae film in patches (vertex-coded): lattice ledges, lower bars, splash zone
        if ( wAlg > 0.0 ) {
          float an = wVN( vec2( hc * 17.0, wp.y * 17.0 ) ) * 0.65 + wVN( vec2( hc * 53.0 + 5.0, wp.y * 53.0 ) ) * 0.35;
          float aM = wAlg * smoothstep( 0.3, 0.7, an + 0.25 * wAlg );
          diffuseColor.rgb = mix( diffuseColor.rgb, diffuseColor.rgb * vec3( 0.42, 0.52, 0.33 ), aM * 0.85 );
        }
      }`);
    // r3b: lime trowelled over a brick core is never planar: slow bulges (+-6 mm over 1-2 m) and trowel waves on the
    // vertical faces, as a shading-normal tilt before the normal map (reads in grazing light, not a silhouette change)
    fs = fs.replace('#include <normal_fragment_maps>', /* glsl */`
      {
        ${WPOS}
        float uv0 = 1.0 - smoothstep( 0.5, 0.85, abs( wn.y ) );
        if ( uv0 > 0.01 ) {
          vec2 tg2 = normalize( vec2( - wn.z, wn.x ) + vec2( 1e-4, 0.0 ) );
          float h2 = dot( wp.xz, tg2 );
          float e = 0.04;
          #define WUND( a, b ) ( 0.006 * wVN( vec2( ( a ) * 0.62, ( b ) * 0.75 ) + 3.0 ) + 0.0022 * wVN( vec2( ( a ) * 2.3 + 7.0, ( b ) * 1.9 ) ) + 0.0007 * wVN( vec2( ( a ) * 7.0, ( b ) * 6.0 + 2.0 ) ) )
          float u0 = WUND( h2, wp.y );
          float dU = ( WUND( h2 + e, wp.y ) - u0 ) / e, dV = ( WUND( h2, wp.y + e ) - u0 ) / e;
          vec3 T3 = vec3( tg2.x, 0.0, tg2.y );
          vec3 wn2 = normalize( wn - ( dU * T3 + dV * vec3( 0.0, 1.0, 0.0 ) ) * uv0 * 2.2 );
          normal = normalize( mat3( viewMatrix ) * wn2 );
          #if defined( USE_NORMALMAP_TANGENTSPACE )
            tbn[ 2 ] = normal;      // tbn was built from the unperturbed normal in normal_fragment_begin
          #endif
        }
      }
      #include <normal_fragment_maps>`);
    shader.fragmentShader = hazeFS(fs, shader);
  });
}

function patchTile(m) {
  chain(m, 'wallsTile3', (shader) => {
    let fs = shader.fragmentShader;
    shader.uniforms.uWTown = TOWN_U;
    fs = fs.replace('#include <common>', '#include <common>\nuniform vec4 uWTown;\n' + VN + 'float wMossOut = 0.0;\nfloat wTownOut = 0.0;\n');
    fs = fs.replace('#include <color_fragment>', /* glsl */`
      #if defined( USE_COLOR )
        float tMoss = vColor.b;
        diffuseColor.rgb *= vec3( vColor.r, vColor.g, max( 0.0, 2.0 * vColor.g - vColor.r ) );
      #else
        float tMoss = 0.3;
      #endif
      {
        ${WPOS}
        float north = smoothstep( - 0.25, 0.8, - wn.z );
        float m1 = wVN( wp.xz * 1.4 + vec2( wp.y * 0.9, 3.1 ) ), m2 = wVN( wp.xz * 6.0 + vec2( wp.y * 4.0 ) ), m3 = wVN( wp.xz * 19.0 + vec2( 1.7, wp.y * 13.0 ) );
        float moss = smoothstep( 0.32, 0.78, tMoss * ( 0.5 + 0.5 * north ) * ( 0.45 + 0.95 * m1 ) ) * ( 0.55 + 0.45 * m2 ) * ( 0.75 + 0.25 * m3 );
        vec3 mossC = mix( vec3( 0.03, 0.042, 0.018 ), vec3( 0.07, 0.085, 0.03 ), m2 );
        diffuseColor.rgb = mix( diffuseColor.rgb, mossC, clamp( moss, 0.0, 1.0 ) * 0.8 );
        wMossOut = moss;
        // pale crustose lichen on the exposed tops
        float l1 = wVN( wp.xz * 11.0 + vec2( wp.y * 7.0, 0.3 ) );
        float lich = smoothstep( 0.74, 0.9, l1 ) * smoothstep( 0.2, 0.6, wn.y ) * ( 1.0 - tMoss ) * ( 0.6 + 0.4 * m1 );
        diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.19, 0.2, 0.165 ), lich * 0.55 );
        // large-scale tonal variation (2-8 m) and soot / rain darkening
        float lv = wVN( wp.xz * 0.22 + vec2( 5.0, wp.y * 0.1 ) );
        diffuseColor.rgb *= 0.82 + 0.3 * lv;
        // r3: borrowed-town roofs are dark 黛瓦 (~0.05-0.07 linear), darker than the garden coping and never
        // paler than the walls; per-roof soot / age variation at 6-20 m scale
        wTownOut = smoothstep( 0.5, 3.0, max( abs( wp.x ) - 28.7, abs( wp.z ) - 22.7 ) );
        float rv = wVN( wp.xz * 0.07 + vec2( 2.0, 9.0 ) );
        diffuseColor.rgb *= ( 1.0 - wTownOut * ( 0.24 + 0.14 * rv ) ) * mix( 1.0, uWTown.y, wTownOut );
      }`);
    fs = fs.replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix( roughnessFactor, 0.95, clamp( wMossOut, 0.0, 1.0 ) * 0.8 );\nroughnessFactor = mix( roughnessFactor, max( roughnessFactor, 0.6 ), wTownOut );');
    shader.fragmentShader = hazeFS(fs, shader);
  });
}

// r5 (arch#16): moon-gate threshold (x, z, sill top y, radius): crease dirt where the ring meets the sill, foot scuffs
const GATE_U = { value: new THREE.Vector4(0, 0, -100, 0) };
function patchBrick(m, drips) {
  chain(m, 'wallsBrick5', (shader) => {
    shader.uniforms.uWDrip = drips;
    if (envU) { shader.uniforms.uRainOccMap = envU.uRainOccMap; shader.uniforms.uRainOccBounds = envU.uRainOccBounds; shader.uniforms.uRainOccValid = envU.uRainOccValid; }
    shader.uniforms.uWGate = GATE_U;
    let fs = shader.fragmentShader;
    fs = fs.replace('#include <common>', '#include <common>\nuniform vec4 uWGate;\nuniform vec4 uWDrip[ 8 ];\n' + VN + OCC);
    fs = fs.replace('#include <map_fragment>', /* glsl */`#include <map_fragment>
      {
        ${WPOS}
        vec2 tg = normalize( vec2( - wn.z, wn.x ) + vec2( 1e-4, 0.0 ) );
        float hc = dot( wp.xz, tg );
        float vert = 1.0 - smoothstep( 0.5, 0.85, abs( wn.y ) );
        float n1 = wVN( vec2( hc * 2.2, wp.y * 2.2 ) ), n2 = wVN( vec2( hc * 13.0, wp.y * 0.7 ) );
        // r3b: algae only where rain reaches (the 半亭 方砖 floor and seat walls under the roof stay dry and grey)
        float bOcc = wallsOccHeight( wp.xz + wn.xz * 0.12 );
        float bExp = mix( 1.0, 1.0 - smoothstep( 0.08, 0.5, bOcc - wp.y ), step( - 50.0, bOcc ) );
        float foot = ( 1.0 - smoothstep( 0.02, 0.75, wp.y ) ) * bExp;
        diffuseColor.rgb = mix( diffuseColor.rgb, diffuseColor.rgb * vec3( 0.42, 0.5, 0.33 ), foot * smoothstep( 0.3, 0.7, n1 ) * 0.85 );
        diffuseColor.rgb *= 1.0 - 0.16 * smoothstep( 0.5, 0.92, n2 ) * vert;      // drip streaks (r5: 0.26 -> 0.16, arch#9)
        // r5 (arch#16): at the moon gate, a dirt crease where the ring dies into the sill and scuffed, darker brick up to
        // ~0.35 m where feet and barrows knock the ring
        {
          vec2 gd = wp.xz - uWGate.xy;
          float nearG = 1.0 - smoothstep( uWGate.w, uWGate.w + 0.3, length( gd ) );
          float hy = wp.y - uWGate.z;
          float crease = ( 1.0 - smoothstep( 0.0, 0.035 + 0.02 * n1, hy ) ) * step( - 0.02, hy );
          float scuff = ( 1.0 - smoothstep( 0.12, 0.38 + 0.08 * n2, hy ) ) * smoothstep( 0.35, 0.75, wVN( vec2( hc * 9.0, wp.y * 14.0 ) ) + 0.25 * n1 );
          diffuseColor.rgb *= 1.0 - nearG * ( 0.42 * crease + 0.2 * scuff );
        }
        diffuseColor.rgb *= 0.9 + 0.2 * n1;
        // r3: wet ledges (window sills, reveal bottoms, hood steps) carry a dark green-black algae film + grit
        float ledge = smoothstep( 0.6, 0.95, wn.y ) * bExp;
        float lg = wVN( vec2( hc * 9.0, wp.y * 3.0 + wp.x * 2.0 ) ) * 0.6 + wVN( vec2( hc * 37.0, wp.z * 37.0 ) ) * 0.4;
        diffuseColor.rgb = mix( diffuseColor.rgb, diffuseColor.rgb * vec3( 0.55, 0.66, 0.42 ), ledge * smoothstep( 0.3, 0.65, lg ) * 0.9 );
        // r5 (detail#15): the 漏窗 sill (reveal bottom) is rain-shadowed in the occlusion map but wind-driven rain and the
        // lattice drips keep it damp: cushions of moss in the corners and along the outer lip
        {
          float sm = 0.0, cb = 0.0;
          for ( int i = 0; i < 8; i ++ ) {
            vec4 w = uWDrip[ i ];
            vec2 d2 = wp.xz - w.xy;
            float hy = abs( wp.y - ( w.z + 0.09 ) );
            float s1 = ( 1.0 - smoothstep( 0.02, 0.07, hy ) ) * ( 1.0 - smoothstep( 0.45, 0.75, length( d2 ) ) );
            if ( s1 > sm ) { sm = s1; cb = smoothstep( 0.22, 0.5, abs( dot( d2, tg ) ) ); }     // toward the sill ends
          }
          float up = smoothstep( 0.6, 0.95, wn.y );
          float mn = wVN( wp.xz * 41.0 + wp.y * 7.0 ) * 0.6 + wVN( wp.xz * 113.0 ) * 0.4;
          float moss = sm * up * smoothstep( 0.62, 0.8, mn + 0.12 * n1 + 0.22 * cb );
          diffuseColor.rgb = mix( diffuseColor.rgb, mix( vec3( 0.035, 0.05, 0.02 ), vec3( 0.07, 0.09, 0.03 ), mn ), moss * 0.85 );
        }
      }`);
    shader.fragmentShader = fs;
  });
}

function patchGlow(m) {
  chain(m, 'wallsGlow3', (shader) => {
    let fs = shader.fragmentShader;
    fs = fs.replace('#include <color_fragment>', /* glsl */`
      #if defined( USE_COLOR )
        diffuseColor.rgb *= vec3( vColor.r, vColor.g, vColor.g );
        float gMask = smoothstep( 0.6, 0.85, vColor.r ) * vColor.b * 2.5;
      #else
        float gMask = 1.0;
      #endif`);
    fs = fs.replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance *= gMask;');
    shader.fragmentShader = hazeFS(fs, shader);
  });
}

/** vertex-colour tints used across buckets: plaster (r, g, streak) | tile (r, g, moss) */
export const TINT = {
  wall: [1, 1, 0.06], latticeWhite: [0.7, 0.69, 0.03], latticeGrey: [0.62, 0.61, 0.03], gable: [1, 1, 0.12],
  ridge: [0.27, 0.28, 0.0], door: [0.52, 0.47, 0.44], bench: [1, 1, 1], iron: [0.11, 0.1, 0.095],
  tileLattice: [0.92, 0.92, 0.08], bed: [0.95, 0.95, 0.85],
};
