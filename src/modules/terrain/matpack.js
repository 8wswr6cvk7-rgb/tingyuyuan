// terrain/matpack.js — r7 s3 matint (M2): granular soil layers generated at load by the procedural material generator
// (src/lookdev/matgen.js, recipes src/lookdev/terrain_recipes.js) and packed into the terrain ground arrays (bake.js layout):
//   A: rgb = albedo (sRGB-encoded, x gain), a = height (0..1 over the recipe's measured height range)
//   B: rg = tangent normal xy (from the float height, true metres), b = roughness, a = AO (macro horizon AO only: the micro AO is
//      already in the generator's albedo, the ground shader multiplies B.a into the indirect light again)
// Brightness: by default each new layer is scaled to the MEAN linear luminance of the layer it replaces (measured on the old bake
// in the same page), so the garden keeps its key / exposure and only the material character changes (?mtsoilmatch=0 = raw
// generator albedo; ?mtsoilk=<k> or per layer ?mtsoilk=s,u,g,l multiplies on top).
// Only runs on ?mtsoil=1 pages (bake.js); the old bake is untouched otherwise.
// look 4 (client 11-04, 'a real multi-layer normal map with its own reflectance', ?mtrefl, default on with mtsoil, =0 = look 3):
//   * the recipes' per-component roughness (RG() in terrain_recipes.js: matte crumb tops, satin fines, quartz / grit sparkle, waxy
//     leaf bits) in B.b of the same texel whose normal is the composite of every component (one height field);
//   * Toksvig / LEAN mips: B's mip levels get roughness = (mean alpha^2 + k x slope variance of the footprint)^(1/4) (GGX alpha = r^2),
//     so mip filtering never turns the aggregate into a smooth sheet at 3-8 m or at the PT bake texel (?mttoks=k, 0 = plain mips)
import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { MatGen } from '../../lookdev/matgen.js';
import { VS, LIB } from '../../lookdev/glsl.js';
import { TERRAIN_RECIPES } from '../../lookdev/terrain_recipes.js';
import { TERRAIN_VARIANTS } from '../../lookdev/terrain_variants.js';

export const MT_LAYERS = { soil: 0, moss: 1, silt: 2, gravel: 3, litter: 4 };

/** URL switches -> options (null = old bake). ?mtsoil=1 ; ?mtsoiln=2048|4096 ; ?mtsoillayers=sug[l] ; ?mtleaf / ?mtlayer add the litter layer ;
 *  ?mtvar=soil:e,gravel:b = a lookdev variant (lookdev/terrain_variants.js) instead of the default recipe of that layer */
export function mtOptions(params) {
  const P = params || new URLSearchParams();
  if (P.get('mtsoil') === '0') return null;   // client 11-05: DEFAULT ON (?mtsoil=0 = the old bake)
  const n = P.has('mtsoiln') ? parseInt(P.get('mtsoiln'), 10) : 4096;   // client 11-05: default 4096
  const N = n >= 4096 ? 4096 : n > 0 && n <= 1024 ? 1024 : 2048;
  const L = (P.get('mtsoillayers') || 'sug').toLowerCase();
  const layer = P.get('mtlayer') !== '0';   // client 11-05: DEFAULT ON
  const leaf = P.has('mtleaf') ? P.get('mtleaf') !== '0' : layer;
  const names = [];
  if (L.includes('s')) names.push('soil');
  if (L.includes('m')) names.push('moss');   // opt-in: the moss layer (stage-2 carpet accepted; not in the default 'sug')
  if (L.includes('u')) names.push('silt');
  if (L.includes('g')) names.push('gravel');
  if (leaf || L.includes('l')) names.push('litter');
  const v4set = /^[a-z]$/.test(P.get('mtv4') || '') ? 'v4' + P.get('mtv4') : P.get('mtv4') === '1' ? 'v4' : 'v4d';   // MT_V4+ DEFAULT = the FROZEN set v4d (lookdev/terrain_v4d.js); ?mtv4=a / b / ... = another frozen set, ?mtv4=1 = the working set
  const v4 = P.get('mtv4') !== '0';   // MT_V4+ GROUND V4 group (DEFAULT ON since 11-11, frozen set v4d; ?mtv4=0 restores): the virtual-scan recipe set + the generated (tufted) moss layer
  if (v4 && names.includes('soil') && !names.includes('moss')) names.splice(names.indexOf('soil') + 1, 0, 'moss');   // MT_V4+
  const refl = P.get('mtrefl') !== '0';
  const toks = refl ? Math.max(0, Math.min(4, parseFloat(P.get('mttoks') ?? '1') || 0)) : 0;
  const kk = (P.get('mtsoilk') || '1').split(',').map(Number).map((v) => (Number.isFinite(v) && v > 0 ? v : 1));
  const gainK = { soil: kk[0], silt: kk[1] ?? kk[0], gravel: kk[2] ?? kk[0], litter: kk[3] ?? kk[0], moss: kk[4] ?? kk[0] };
  const vars = Object.fromEntries((P.get('mtvar') || '').split(',').map((s) => s.split(':')).filter(([k, v]) => v && TERRAIN_VARIANTS[`${k}_${v}`]));
  if (v4) for (const k of names) if (!vars[k] && TERRAIN_VARIANTS[k + '_v4']) vars[k] = TERRAIN_VARIANTS[k + '_' + v4set] ? v4set : 'v4';   // MT_V4+ an explicit ?mtvar wins; an unknown set letter falls back to the working set
  if (!vars.litter && names.includes('litter') && P.get('mtlitterfix') !== '0') vars.litter = 'q';   // MT_LITFIX+ the litter tile without the plate mosaic (lookdev/litter_fix.js, variant q; DEFAULT ON since 11-11, ?mtlitterfix=0 restores; an explicit ?mtvar and the v4 sets win)
  return { N, names, depth: names.includes('litter') ? 5 : 4, match: P.get('mtsoilmatch') !== '0', gainK, vars, refl, toks, film: P.get('mtfilm') === '1' || (P.get('mtwet') === '1' && P.get('mtfilm') !== '0') };
}

const PACK = /* glsl */`
uniform sampler2D tS, tAO, tL;
uniform vec2 uHr; uniform float uGain, uAOk; uniform int uOut;
vec3 enc( vec3 c ) { return pow( clamp( c, 0.0, 1.0 ), vec3( 1.0 / 2.2 ) ); }
void main() {
  ivec2 px = ivec2( gl_FragCoord.xy );
  vec4 s = texelFetch( tS, px, 0 ), a = texelFetch( tAO, px, 0 ), l = texelFetch( tL, px, 0 );
  if ( uOut == 0 ) {
    gl_FragColor = vec4( enc( l.rgb * uGain ), clamp( ( s.r - uHr.x ) / max( uHr.y - uHr.x, 1e-6 ), 0.0, 1.0 ) );
  } else {
    float hl = texelFetch( tS, wrapPx( px - ivec2( 1, 0 ) ), 0 ).r, hr = texelFetch( tS, wrapPx( px + ivec2( 1, 0 ) ), 0 ).r;
    float hd = texelFetch( tS, wrapPx( px - ivec2( 0, 1 ) ), 0 ).r, hu = texelFetch( tS, wrapPx( px + ivec2( 0, 1 ) ), 0 ).r;
    vec3 n = normalize( vec3( - ( hr - hl ), - ( hu - hd ), 2.0 * texM() ) );
    gl_FragColor = vec4( n.xy * 0.5 + 0.5, clamp( l.a, 0.0, 1.0 ), mix( 1.0, clamp( a.g, 0.0, 1.0 ), uAOk ) );
  }
}`;
// mean linear luminance of one array layer (or of a generator look target): 64^2 samples of a coarse mip
const MEAN_ARR = /* glsl */`
uniform highp sampler2DArray tArr; uniform float uLayer, uLod;
void main() {
  vec2 uv = ( floor( gl_FragCoord.xy ) + 0.5 ) / 64.0;
  vec3 c = pow( textureLod( tArr, vec3( uv, uLayer ), uLod ).rgb, vec3( 2.2 ) );
  gl_FragColor = vec4( dot( c, vec3( 0.2126, 0.7152, 0.0722 ) ), 0.0, 0.0, 1.0 );
}`;
const MEAN_LOOK = /* glsl */`
uniform sampler2D tL;
void main() {
  ivec2 p = ivec2( floor( gl_FragCoord.xy ) * float( uN ) / 64.0 );
  vec3 c = vec3( 0.0 );
  for ( int j = 0; j < 4; j ++ ) for ( int i = 0; i < 4; i ++ ) c += texelFetch( tL, p + ivec2( i, j ) * ( uN / 256 ), 0 ).rgb;
  c /= 16.0;
  gl_FragColor = vec4( dot( c, vec3( 0.2126, 0.7152, 0.0722 ) ), 0.0, 0.0, 1.0 );
}`;

// Toksvig / LEAN moments, progressive: level-1 moments from 2 x 2 level-0 texels of the B array, then 2 x 2 of the previous level
// (never sampling B while one of its levels is the render target: WebGL feedback loop). M = (mean nx, mean ny, mean nx^2 + ny^2,
// mean alpha^2), Q = (mean AO); B level L = (mean n.xy, (mean alpha^2 + k var)^(1/4), mean AO).
const TOKS_0 = /* glsl */`
uniform highp sampler2DArray tB; uniform float uLayer; uniform int uOut;
void main() {
  ivec2 p = ivec2( gl_FragCoord.xy ) * 2; vec4 m = vec4( 0.0 ); float ao = 0.0;
  for ( int j = 0; j < 2; j ++ ) for ( int i = 0; i < 2; i ++ ) {
    vec4 b = texelFetch( tB, ivec3( p + ivec2( i, j ), int( uLayer ) ), 0 );
    vec2 n = b.xy * 2.0 - 1.0; float a = b.z * b.z;
    m += vec4( n, dot( n, n ), a * a ); ao += b.w;
  }
  gl_FragColor = uOut == 0 ? m * 0.25 : vec4( ao * 0.25, 0.0, 0.0, 1.0 );
}`;
const TOKS_N = /* glsl */`
uniform sampler2D tM;
void main() {
  ivec2 p = ivec2( gl_FragCoord.xy ) * 2;
  gl_FragColor = 0.25 * ( texelFetch( tM, p, 0 ) + texelFetch( tM, p + ivec2( 1, 0 ), 0 ) + texelFetch( tM, p + ivec2( 0, 1 ), 0 ) + texelFetch( tM, p + ivec2( 1, 1 ), 0 ) );
}`;
const TOKS_W = /* glsl */`
uniform sampler2D tM, tQ; uniform float uK;
void main() {
  ivec2 p = ivec2( gl_FragCoord.xy );
  vec4 m = texelFetch( tM, p, 0 ); float ao = texelFetch( tQ, p, 0 ).r;
  float v = max( m.z - dot( m.xy, m.xy ), 0.0 );
  gl_FragColor = vec4( clamp( m.xy * 0.5 + 0.5, 0.0, 1.0 ), clamp( sqrt( sqrt( m.w + uK * v ) ), 0.0, 1.0 ), ao );
}`;

function toksvigMips(renderer, quad, B, layers, N, k) {
  const uni = (o) => Object.fromEntries(Object.entries(o).map(([kk, v]) => [kk, { value: v }]));
  const mk = (fs, u) => new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: VS, fragmentShader: LIB + fs, depthTest: false, depthWrite: false, uniforms: uni({ uSeed: 1, uTile: 0.8, uN: N, ...u }) });
  const m0 = mk(TOKS_0, { tB: B.texture, uLayer: 0, uOut: 0 }), mn = mk(TOKS_N, { tM: null }), mw = mk(TOKS_W, { tM: null, tQ: null, uK: k });
  const levels = Math.round(Math.log2(N));
  const opt = { type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false };
  const M = [], Q = [];
  for (let L = 1; L <= levels; L++) { const n = N >> L; M[L] = new THREE.WebGLRenderTarget(n, n, opt); Q[L] = new THREE.WebGLRenderTarget(n, n, opt); }
  const vp = B.viewport.clone(), sc = B.scissor.clone(), st = B.scissorTest;
  for (const layer of layers) {
    m0.uniforms.uLayer.value = layer;
    quad.material = m0;
    m0.uniforms.uOut.value = 0; renderer.setRenderTarget(M[1]); quad.render(renderer);
    m0.uniforms.uOut.value = 1; renderer.setRenderTarget(Q[1]); quad.render(renderer);
    for (let L = 1; L <= levels; L++) {
      if (L > 1) {
        quad.material = mn;
        mn.uniforms.tM.value = M[L - 1].texture; renderer.setRenderTarget(M[L]); quad.render(renderer);
        mn.uniforms.tM.value = Q[L - 1].texture; renderer.setRenderTarget(Q[L]); quad.render(renderer);
      }
      const n = N >> L;
      B.viewport.set(0, 0, n, n); B.scissor.set(0, 0, n, n); B.scissorTest = false;
      quad.material = mw; mw.uniforms.tM.value = M[L].texture; mw.uniforms.tQ.value = Q[L].texture;
      renderer.setRenderTarget(B, layer, L); quad.render(renderer);
    }
  }
  B.viewport.copy(vp); B.scissor.copy(sc); B.scissorTest = st;
  for (let L = 1; L <= levels; L++) { M[L].dispose(); Q[L].dispose(); }
  m0.dispose(); mn.dispose(); mw.dispose();
}

function readMean(renderer, quad, material) {
  const rt = new THREE.WebGLRenderTarget(64, 64, { type: THREE.FloatType, depthBuffer: false });
  quad.material = material; renderer.setRenderTarget(rt); quad.render(renderer);
  const buf = new Float32Array(64 * 64 * 4); renderer.readRenderTargetPixels(rt, 0, 0, 64, 64, buf);
  rt.dispose();
  let s = 0; for (let i = 0; i < 64 * 64; i++) s += buf[i * 4];
  return s / (64 * 64);
}

// >>> MT_FILM
// GROUND V2 (?mtfilm): per layer, the height spread a lookup at mip L does NOT resolve (std of the level-0 height minus the std of level L)
// and the rms micro slope - the ground shader folds them into the water-film coverage / grain masking (terrain/ground.js mtFilmAt)
const HSTAT = /* glsl */`
uniform highp sampler2DArray tArr, tNrm; uniform float uLayer;
void main() {
  ivec2 q = ivec2( gl_FragCoord.xy );
  int lod = q.x / 64, n = max( uN >> lod, 1 );
  ivec2 c = ivec2( q.x - lod * 64, q.y );
  float h = texelFetch( tArr, ivec3( ( c * max( n / 64, 1 ) + 3 ) % n, int( uLayer ) ), lod ).a;
  vec2 nn = texelFetch( tNrm, ivec3( ( c * ( uN / 64 ) + 7 ) % uN, int( uLayer ) ), 0 ).xy * 2.0 - 1.0;
  gl_FragColor = vec4( h, h * h, min( dot( nn, nn ) / max( 1.0 - dot( nn, nn ), 1e-3 ), 25.0 ), 1.0 );
}`;
function heightStats(renderer, quad, arrays, mt) {
  const names = Object.keys(MT_LAYERS), depth = Math.min(5, arrays.A.depth ?? mt.depth);
  const mat = new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: VS, fragmentShader: LIB + HSTAT, depthTest: false, depthWrite: false,
    uniforms: { uSeed: { value: 1 }, uTile: { value: 0.8 }, uN: { value: mt.N }, tArr: { value: arrays.A.texture }, tNrm: { value: arrays.B.texture }, uLayer: { value: 0 } } });
  const rt = new THREE.WebGLRenderTarget(512, 64, { type: THREE.FloatType, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
  const buf = new Float32Array(512 * 64 * 4), hs = new Array(40).fill(0), sl = new Array(5).fill(0.3), hm = new Array(5).fill(0.5), layers = {};
  quad.material = mat;
  for (let L = 0; L < depth; L++) {
    mat.uniforms.uLayer.value = L; renderer.setRenderTarget(rt); quad.render(renderer);
    renderer.readRenderTargetPixels(rt, 0, 0, 512, 64, buf);
    const mean = [], vr = []; let s2 = 0;
    for (let lod = 0; lod < 8; lod++) {
      let a = 0, b = 0;
      for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) { const i = (y * 512 + lod * 64 + x) * 4; a += buf[i]; b += buf[i + 1]; if (lod === 0) s2 += buf[i + 2]; }
      a /= 4096; b /= 4096; mean.push(a); vr.push(Math.max(b - a * a, 0));
    }
    for (let lod = 0; lod < 8; lod++) hs[L * 8 + lod] = +Math.sqrt(Math.max(vr[0] - vr[lod], 0)).toFixed(4);
    sl[L] = +Math.sqrt(s2 / 4096).toFixed(4); hm[L] = +mean[0].toFixed(4);
    layers[names[L]] = { hMean: +mean[0].toFixed(4), hStd: +Math.sqrt(vr[0]).toFixed(4), hStdLod: hs.slice(L * 8, L * 8 + 8), slopeRms: sl[L] };
  }
  rt.dispose(); mat.dispose();
  return { hs, sl, hm, layers };
}
// <<< MT_FILM
/**
 * Generate and pack the switched layers into the ground arrays { A, B } (WebGLArrayRenderTargets, size mt.N).
 * Call AFTER the old bake wrote every layer (the old means are measured from it). Returns stats for the console / cap.json.
 */
export async function packMatLayers(renderer, arrays, mt, helpers = {}) {
  const t0 = performance.now();
  const gen = new MatGen(renderer, { N: mt.N });
  const quad = new FullScreenQuad(null);
  const uni = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, { value: v }]));
  const common = { uSeed: 1, uTile: 0.8, uN: mt.N };
  const pack = new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: VS, fragmentShader: LIB + PACK, depthTest: false, depthWrite: false,
    uniforms: uni({ ...common, tS: null, tAO: null, tL: null, uHr: new THREE.Vector2(), uGain: 1, uAOk: 1, uOut: 0 }) });
  const meanArr = new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: VS, fragmentShader: LIB + MEAN_ARR, depthTest: false, depthWrite: false,
    uniforms: uni({ ...common, tArr: arrays.A.texture, uLayer: 0, uLod: Math.log2(mt.N / 64) }) });
  const meanLook = new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: VS, fragmentShader: LIB + MEAN_LOOK, depthTest: false, depthWrite: false,
    uniforms: uni({ ...common, tL: null }) });
  const prev = renderer.getRenderTarget();
  const stats = { N: mt.N, layers: {} };
  const recipeOf = (name) => {   // (same rule as the loop below)
    const recipe0 = (mt.vars?.[name] && TERRAIN_VARIANTS[`${name}_${mt.vars[name]}`]) || TERRAIN_RECIPES[name];
    return mt.refl ? { ...recipe0, name: recipe0.name + '+refl', lib: '#define MT_REFL_GEN' + String.fromCharCode(10) + (recipe0.lib || '') } : recipe0;
  };
  // single-file r1: every generator program compiled in parallel first, off the main thread (was 37 s of sync links)
  try { stats.prepPrograms = await gen.prepare(mt.names.map(recipeOf), [pack, meanArr, meanLook]); } catch (e) { console.warn('[terrain] matgen prepare', e); }
  for (const name of mt.names) {
    if (helpers.yield) await helpers.yield();
    const ts = performance.now();
    const recipe0 = (mt.vars?.[name] && TERRAIN_VARIANTS[`${name}_${mt.vars[name]}`]) || TERRAIN_RECIPES[name], layer = MT_LAYERS[name];
    const recipe = mt.refl ? { ...recipe0, name: recipe0.name + '+refl', lib: '#define MT_REFL_GEN' + String.fromCharCode(10) + (recipe0.lib || '') } : recipe0;
    const res = gen.run(recipe, { N: mt.N });
    const hr = gen.heightRange(res);
    meanLook.uniforms.tL.value = res.look.texture; meanLook.uniforms.uN.value = mt.N;
    const newMean = readMean(renderer, quad, meanLook);
    // the litter layer replaces nothing: match it to the humus it lies on (old soil layer 0)
    meanArr.uniforms.uLayer.value = name === 'litter' ? 0 : layer;
    const oldMean = mt.match ? readMean(renderer, quad, meanArr) : newMean;
    const gain = (mt.match ? Math.min(3, Math.max(0.33, oldMean / Math.max(newMean, 1e-5))) * (recipe.meanK ?? 1) : 1) * (mt.gainK[name] ?? 1);
    const u = pack.uniforms;
    u.tS.value = res.state.texture; u.tAO.value = res.ao.texture; u.tL.value = res.look.texture;
    u.uHr.value.set(hr[0], hr[1]); u.uGain.value = gain; u.uTile.value = recipe.tile; u.uN.value = mt.N; u.uAOk.value = 1;
    quad.material = pack;
    u.uOut.value = 0; renderer.setRenderTarget(arrays.A, layer); quad.render(renderer);
    u.uOut.value = 1; renderer.setRenderTarget(arrays.B, layer); quad.render(renderer);
    res.dispose();
    stats.layers[name] = { layer, recipe: recipe.name, tile: recipe.tile, reliefMM: +((hr[1] - hr[0]) * 1000).toFixed(1), oldMean: +oldMean.toFixed(4), newMean: +newMean.toFixed(4), gain: +gain.toFixed(3), ms: Math.round(performance.now() - ts) };
  }
  if (mt.toks > 0) {
    const tt = performance.now();
    const tl = [...new Set([...mt.names.map((n) => MT_LAYERS[n]), MT_LAYERS.moss])];   // + the moss layer (old bake or generated)
    toksvigMips(renderer, quad, arrays.B, tl, mt.N, mt.toks);
    stats.toksvig = { k: mt.toks, ms: Math.round(performance.now() - tt) };
  }
  if (mt.film) stats.hstat = heightStats(renderer, quad, arrays, mt);   // MT_FILM+
  stats.refl = mt.refl;
  renderer.setRenderTarget(prev);
  pack.dispose(); meanArr.dispose(); meanLook.dispose(); quad.dispose();
  for (const m of gen.programs.values()) m.dispose();
  stats.ms = Math.round(performance.now() - t0);
  console.log('[mt] soil layers', JSON.stringify(stats));
  return stats;
}
