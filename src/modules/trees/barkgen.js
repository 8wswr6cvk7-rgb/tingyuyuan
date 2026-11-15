// trees/barkgen.js — r7 s3 matint (M3): bark maps from the procedural generator (src/lookdev/matgen.js, recipes of the bark polish
// round src/lookdev/bark2.js + bark2fam.js) instead of bark_tex.js, behind ?mtbark=1 (default off = bark_tex.js exactly).
// Per bark TYPE (materials are shared per type, species tint rides on vertex attributes): the family recipe is generated at N x N
// (tile 0.6 x 0.6 m) and packed twice along v into the existing 0.6 x 1.2 m bark tile (N x 2N targets), so the bark material's UV
// math, the PT texture-array slots (one big layer per map, as before) and the moss / lichen / streak shading stay unchanged:
//   map    = sRGB albedo x gain (gain: mean linear luminance of the old type map, ?mtbarkmatch=0 = the generator's own albedo)
//   normal = tangent normal from the float height (true metres)      orm = (macro AO, roughness, 0)
// Type -> family (bark2 delivered camphor2, pine2, smooth2, warty2; the others are my pick, see TYPE_FAMILY):
import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { MatGen } from '../../lookdev/matgen.js';
import { VS, LIB } from '../../lookdev/glsl.js';
import { BARK2_RECIPES } from '../../lookdev/bark2.js';
import { BARK2_FAMILIES } from '../../lookdev/bark2fam.js';

export const TYPE_FAMILY = {
  fine: 'camphor2',       // 香樟 camphor (the client photo), 西府海棠 crabapple shares the type
  fissured: 'camphor2',   // 银杏 ginkgo, 枫杨 wingnut: old trunks are longitudinally furrowed (ridge network) - my pick
  willow: 'camphor2',     // 垂柳 willow: deep furrowed grey-brown network - my pick (tinted by the species colour)
  plated: 'pine2',        // 黑松 black pine
  smooth: 'smooth2',      // 鸡爪槭 maple, 白玉兰 magnolia, 桂花 osmanthus, 枇杷 loquat, 蜡梅 wintersweet
  mottled: 'smooth2',     // 紫薇 crape myrtle, 榉 zelkova: thin smooth bark (their flaking patches stay in the tree shader's tint) - my pick
  warty: 'warty2',        // 朴树 hackberry
  // gnarled (梅 plum) and strips (石榴 pomegranate, 罗汉松 podocarpus) keep bark_tex.js: no fitting family yet
};
const ALL = { ...BARK2_RECIPES, ...BARK2_FAMILIES };

export function mtBarkOptions(params) {
  const P = params || new URLSearchParams(typeof location !== 'undefined' ? location.search : '');
  if (P.get('mtbark') === '0') return null;   // client 11-05: DEFAULT ON (?mtbark=0 = the old bark)
  const n = parseInt(P.get('mtbarkn'), 10);
  const only = (P.get('mtbarktypes') || '').split(',').filter(Boolean);
  // ?mtbarkn=4096 applies to the hero camphor type ('fine') only; every other type stays <= 2048 (VRAM: 4096 x 8192 x 3 maps ~ 0.5 GB per type)
  return { N: n >= 4096 ? 4096 : n > 0 && n <= 1024 ? 1024 : 2048, match: P.get('mtbarkmatch') !== '0', k: Math.max(0.3, Math.min(3, parseFloat(P.get('mtbarkk')) || 1)), only };
}

const PACK = /* glsl */`
uniform sampler2D tS, tAO, tL; uniform float uGain; uniform int uOut;
void main() {
  ivec2 px = ivec2( gl_FragCoord.xy ); px.y = px.y % uN;            // N x 2N target: the 0.6 m tile twice along the stem
  vec4 s = texelFetch( tS, px, 0 ), a = texelFetch( tAO, px, 0 ), l = texelFetch( tL, px, 0 );
  if ( uOut == 0 ) gl_FragColor = vec4( clamp( l.rgb * uGain, 0.0, 1.0 ), 1.0 );   // linear: the sRGB8 target encodes on write (as bark_tex.js)
  else if ( uOut == 1 ) {
    float hl = texelFetch( tS, wrapPx( px - ivec2( 1, 0 ) ), 0 ).r, hr = texelFetch( tS, wrapPx( px + ivec2( 1, 0 ) ), 0 ).r;
    float hd = texelFetch( tS, wrapPx( px - ivec2( 0, 1 ) ), 0 ).r, hu = texelFetch( tS, wrapPx( px + ivec2( 0, 1 ) ), 0 ).r;
    vec3 n = normalize( vec3( - ( hr - hl ), - ( hu - hd ), 2.0 * texM() ) );
    gl_FragColor = vec4( n * 0.5 + 0.5, 1.0 );
  } else gl_FragColor = vec4( clamp( a.g, 0.0, 1.0 ), clamp( l.a, 0.0, 1.0 ), 0.0, 1.0 );
}`;
const MEAN_TEX = /* glsl */`
uniform sampler2D tM; uniform int uSrgb;
void main() {
  vec2 uv = ( floor( gl_FragCoord.xy ) + 0.5 ) / 64.0;
  vec3 c = textureLod( tM, uv, 5.0 ).rgb; if ( uSrgb == 1 ) c = pow( c, vec3( 2.2 ) );
  gl_FragColor = vec4( dot( c, vec3( 0.2126, 0.7152, 0.0722 ) ), 0.0, 0.0, 1.0 );
}`;

/**
 * Replace the maps of the switched bark types in `out` (the buildBarkTextures result: { type: { map, normalMap, ormMap } }).
 * Returns stats (also on out._mt).
 */
export async function genBarkTextures(renderer, out, mt, { yieldFn = null } = {}) {
  const t0 = performance.now();
  const gen = new MatGen(renderer, { N: Math.min(mt.N, 2048) });
  const quad = new FullScreenQuad(null);
  const uni = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, { value: v }]));
  const pack = new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: VS, fragmentShader: LIB + PACK, depthTest: false, depthWrite: false,
    uniforms: uni({ uSeed: 1, uTile: 0.6, uN: 2048, tS: null, tAO: null, tL: null, uGain: 1, uOut: 0 }) });
  const meanM = new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: VS, fragmentShader: LIB + MEAN_TEX, depthTest: false, depthWrite: false,
    uniforms: uni({ uSeed: 1, uTile: 0.6, uN: 2048, tM: null, uSrgb: 1 }) });
  const mean = (tex, srgb) => {
    const rt = new THREE.WebGLRenderTarget(64, 64, { type: THREE.FloatType, depthBuffer: false });
    meanM.uniforms.tM.value = tex; meanM.uniforms.uSrgb.value = srgb ? 1 : 0;
    quad.material = meanM; renderer.setRenderTarget(rt); quad.render(renderer);
    const b = new Float32Array(64 * 64 * 4); renderer.readRenderTargetPixels(rt, 0, 0, 64, 64, b); rt.dispose();
    let s = 0; for (let i = 0; i < 64 * 64; i++) s += b[i * 4]; return s / 4096;
  };
  const mk = (cs, N) => new THREE.WebGLRenderTarget(N, 2 * N, { type: THREE.UnsignedByteType, format: THREE.RGBAFormat, depthBuffer: false, generateMipmaps: true,
    minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, colorSpace: cs, anisotropy: 8 });
  const prev = renderer.getRenderTarget();
  const stats = { N: mt.N, types: {} };
  const famRes = {};
  // single-file r1: compile every generator program in parallel first, off the main thread (was 9 s of sync links)
  try {
    const fams = [...new Set(Object.entries(TYPE_FAMILY).filter(([type]) => out[type] && !(mt.only.length && !mt.only.includes(type))).map(([, fam]) => fam))];
    stats.prepPrograms = await gen.prepare(fams.map((f) => ALL[f]), [pack, meanM]);
  } catch (e) { console.warn('[trees] matgen prepare', e); }
  for (const [type, fam] of Object.entries(TYPE_FAMILY)) {
    if (!out[type] || (mt.only.length && !mt.only.includes(type))) continue;
    if (yieldFn) await yieldFn();
    const ts = performance.now();
    const recipe = ALL[fam];
    if (!recipe) continue;
    const N = type === 'fine' ? mt.N : Math.min(mt.N, 2048), fk = fam + '@' + N;
    const res = famRes[fk] || (famRes[fk] = gen.run(recipe, { N }));
    // gain: old map mean / new albedo mean (the new albedo read through a temporary sRGB pack at gain 1)
    const u = pack.uniforms;
    u.tS.value = res.state.texture; u.tAO.value = res.ao.texture; u.tL.value = res.look.texture; u.uTile.value = recipe.tile; u.uN.value = N;
    quad.material = pack;
    const aRT = mk(THREE.SRGBColorSpace, N), nRT = mk(THREE.NoColorSpace, N), oRT = mk(THREE.NoColorSpace, N);
    u.uGain.value = 1; u.uOut.value = 0; renderer.setRenderTarget(aRT); quad.render(renderer);
    const newMean = mean(aRT.texture, false), oldMean = mean(out[type].map, false);   // sRGB8 textures decode on fetch
    const gain = (mt.match ? Math.min(4, Math.max(0.25, oldMean / Math.max(newMean, 1e-5))) : 1) * mt.k;
    if (Math.abs(gain - 1) > 1e-3) { quad.material = pack; u.uGain.value = gain; renderer.setRenderTarget(aRT); quad.render(renderer); }
    quad.material = pack;
    u.uOut.value = 1; renderer.setRenderTarget(nRT); quad.render(renderer);
    u.uOut.value = 2; renderer.setRenderTarget(oRT); quad.render(renderer);
    for (const k of ['map', 'normalMap', 'ormMap']) out[type][k].dispose?.();
    out[type] = { map: aRT.texture, normalMap: nRT.texture, ormMap: oRT.texture };
    for (const [k, v] of Object.entries(out[type])) v.name = `bark_${type}_${k}_mt`;
    stats.types[type] = { family: fam, N, oldMean: +oldMean.toFixed(4), newMean: +newMean.toFixed(4), gain: +gain.toFixed(3), ms: Math.round(performance.now() - ts) };
  }
  for (const r of Object.values(famRes)) r.dispose();
  renderer.setRenderTarget(prev);
  pack.dispose(); meanM.dispose(); quad.dispose();
  for (const m of gen.programs.values()) m.dispose();
  stats.ms = Math.round(performance.now() - t0);
  out._mt = stats;
  console.log('[mt] bark', JSON.stringify(stats));
  return stats;
}
