// lookdev/terrain_variants.js — r7 s3 matint variant looks (b-e): in-page variants of the game humus / gravel (terrain_recipes.js), rendered
// side by side in one lookdev page (ldcap.mjs) and offered to the client as choices. Garden: ?mtvar=soil:e,gravel:b picks one
// (terrain/matpack.js; default = the T_* recipes unchanged). Each variant changes ONE thing, 'e' combines b + c + d.
import { T_HUMUS, T_GRAVEL, T_LITTER, crumbStep, fibres, flakes, chipsG } from './terrain_recipes.js';
import { TERRAIN_V4 } from './terrain_v4.js';   // MT_V4+ the 'virtual scan' set (?mtv4=1 picks all of it, ?mtvar=<layer>:v4 one)
import { TERRAIN_V4 as TERRAIN_V4D } from './terrain_v4d.js';   // MT_V4+ FROZEN set v4d (?mtv4=d; tools/freeze_v4.py)
import { TERRAIN_V4 as TERRAIN_V4C } from './terrain_v4c.js';   // MT_V4+ FROZEN set v4c (?mtv4=c; tools/freeze_v4.py)
import { T_LITTER_FIX, T_LITTER_FIX_Q } from './litter_fix.js';   // the default litter tile without the plate mosaic (?mtvar=litter:p; planner 11-11; not the default yet)
import { TERRAIN_V4 as TERRAIN_V4B } from './terrain_v4b.js';   // MT_V4+ FROZEN set v4b (?mtv4=b; tools/freeze_v4.py)
import { TERRAIN_V4 as TERRAIN_V4A } from './terrain_v4a.js';   // MT_V4+ FROZEN set v4a (?mtv4=a; tools/freeze_v4.py)

const rep = (s, a, b) => { if (!s.includes(a)) console.warn('[mtvar] look line not found:', a.slice(0, 60)); return s.replace(a, b); };
const at = (steps, i, step) => steps.map((s, j) => (j === i ? step : s));
const idx = (steps, name, nth = 0) => steps.map((s, i) => [s.name, i]).filter(([n]) => n === name)[nth][1];
const H = T_HUMUS.steps, G = T_GRAVEL.steps;

// ------------------------------------------------------------------------------------------------- humus (layer 0)
// b finer: no 8-16 mm aggregates, crumbs 2.2 - 4.8 mm (was 3 - 6.5), a little more fines in the gaps
const hFiner = (steps) => at(at(steps, idx(steps, 'crumbs'), crumbStep('crumbs', 96, 2, 0.88, 0.0022, 0.0048, 0.4, 0.7, [0.15, 0.45], 2.2, 2)),
  idx(steps, 'fines'), { name: 'fines', fines: { f0: 0.0005, concave: 0.25, talus: 0.5, rate: 0.12, cls: 0, cover: 0.0007, passes: [[8, 40], [4, 50], [2, 60], [1, 90]] } })
  .filter((s) => s.name !== 'aggregates');
// c more fibrous: denser / longer fibres, one more fine fibre pass, more flakes
const hFibre = (steps) => [...at(at(at(steps, idx(steps, 'fibres', 0), fibres(110, 2, 0.95, 2.5, 6.0)), idx(steps, 'fibres', 1), fibres(160, 1, 0.75, 1.5, 4.0)),
  idx(steps, 'litter flakes'), flakes(320, 0.8, 0.0006, 0.0018)), fibres(220, 1, 0.35, 3.0, 8.0)];
// d lower lump contrast: flatter crumbs, half the cavity / convexity shading, softer micro AO
const hFlatSteps = (steps) => at(steps, idx(steps, 'crumbs'), crumbStep('crumbs', 72, 2, 0.88, 0.003, 0.0065, 0.3, 0.55, [0.2, 0.5], 2.2, 2));
const hFlatLook = (s) => rep(rep(rep(s,
  'col *= 1.0 + clamp( - cf / 0.0004, 0.0, 1.0 ) * 0.1 - clamp( cf / 0.0006, 0.0, 1.0 ) * 0.1;', 'col *= 1.0 + clamp( - cf / 0.0004, 0.0, 1.0 ) * 0.05 - clamp( cf / 0.0006, 0.0, 1.0 ) * 0.05;'),
  'col *= 1.0 + clamp( - cv / 0.0015, 0.0, 1.0 ) * 0.14;', 'col *= 1.0 + clamp( - cv / 0.0015, 0.0, 1.0 ) * 0.07;'),
  'col *= pow( ao.r, 0.8 );', 'col *= pow( ao.r, 0.6 );');
const humus = (k, label, steps, look = T_HUMUS.look) => ({ ...T_HUMUS, name: 'mt_humus_' + k, label: '腐殖土 ' + k + ' ' + label, steps, look });

// ------------------------------------------------------------------------------------------------ gravel (layer 3)
// b fewer, larger, more distinct stones; less grit / sand carpet
const gBig = (steps) => {
  let s = at(steps, idx(steps, 'stones L'), chipsG('stones L', 14, 1, 0.75, 0.012, 0.028, [0.2, 0.4], 0.55, 0.85, 61));
  s = at(s, idx(s, 'stones M'), chipsG('stones M', 44, 2, 0.6, 0.003, 0.008, [0.12, 0.32], 0.6, 0.85, 61));
  s = at(s, idx(s, 'grit'), chipsG('grit', 330, 1, 0.6, 0.0004, 0.0012, [0.1, 0.35], 0.75, 0.8, 73, 9));
  s = at(s, idx(s, 'grit 2'), chipsG('grit 2', 520, 1, 0.25, 0.00025, 0.0007, [0.1, 0.35], 0.8, 0.85, 79, 11));
  const sand = s[idx(s, 'sand')]; s = at(s, idx(s, 'sand'), { ...sand, scatter: { ...sand.scatter, glsl: rep(sand.scatter.glsl, '> 0.38 )', '> 0.2 )') } });
  return s;
};
// c grit in tighter patches (bare soil between), small stones clumped too
const gClump = (steps) => {
  let s = at(steps, idx(steps, 'grit'), chipsG('grit', 330, 1, 0.85, 0.0004, 0.0012, [0.1, 0.35], 0.75, 0.97, 73, 6));
  s = at(s, idx(s, 'grit 2'), chipsG('grit 2', 520, 1, 0.45, 0.00025, 0.0007, [0.1, 0.35], 0.8, 0.97, 79, 7));
  return at(s, idx(s, 'stones S'), chipsG('stones S', 130, 2, 0.72, 0.0011, 0.0028, [0.15, 0.4], 0.65, 0.88, 71, 6));
};
// d darker soil (x0.9, garden meanK 0.6), darker cleaner stone tops (less dust film)
const gDarkLook = (s) => rep(rep(rep(s,
  'vec3 soilA = vec3( 0.043, 0.034, 0.023 ), soilB = vec3( 0.072, 0.057, 0.038 );', 'vec3 soilA = vec3( 0.039, 0.031, 0.021 ), soilB = vec3( 0.065, 0.051, 0.034 );'),
  'col = stoneCol( t, x, uv ) * 0.7;', 'col = stoneCol( t, x, uv ) * 0.6;'),
  'col = mix( col, soilB * 1.1, 0.05 + 0.35 * ( 1.0 - ao.g ) + 0.25 * smoothstep( 0.0003, 0.0008, F ) );', 'col = mix( col, soilB * 1.1, 0.02 + 0.22 * ( 1.0 - ao.g ) + 0.2 * smoothstep( 0.0003, 0.0008, F ) );');
const gravel = (k, label, steps, look = T_GRAVEL.look, meanK = T_GRAVEL.meanK) => ({ ...T_GRAVEL, name: 'mt_gravel_' + k, label: '砾石土 ' + k + ' ' + label, steps, look, meanK });

// look 4 reflectance stack as the garden generates it on ?mtrefl pages (matpack.js adds the same define): lookdev balls mt_*_r
const refl = (r, k, label) => ({ ...r, name: r.name + '_r', label: r.label + ' ' + label, lib: '#define MT_REFL_GEN' + String.fromCharCode(10) + r.lib });
export const TERRAIN_VARIANTS = {
  soil_r: refl(T_HUMUS, 'r', '分层反射'), gravel_r: refl(T_GRAVEL, 'r', '分层反射'), litter_r: refl(T_LITTER, 'r', '分层反射'),
  soil_b: humus('b', '更细（去大团粒）', hFiner(H)),
  soil_c: humus('c', '更多纤维', hFibre(H)),
  soil_d: humus('d', '团块对比更低', hFlatSteps(H), hFlatLook(T_HUMUS.look)),
  soil_e: humus('e', 'b+c+d', hFibre(at(hFiner(H), idx(hFiner(H), 'crumbs'), crumbStep('crumbs', 96, 2, 0.88, 0.0022, 0.0048, 0.3, 0.55, [0.2, 0.5], 2.2, 2))), hFlatLook(T_HUMUS.look)),
  gravel_b: gravel('b', '石子更大更少、砂更少', gBig(G)),
  gravel_c: gravel('c', '砂更成团', gClump(G)),
  gravel_d: gravel('d', '更暗、石面更净', G, gDarkLook(T_GRAVEL.look), 0.6),
  gravel_e: gravel('e', 'b+c+d', gClump(gBig(G)), gDarkLook(T_GRAVEL.look), 0.6),
  litter_p: T_LITTER_FIX, litter_q: T_LITTER_FIX_Q,
  ...Object.fromEntries(Object.entries(TERRAIN_V4).map(([k, r]) => [k + '_v4', r])),   // MT_V4+ soil_v4, gravel_v4, silt_v4, litter_v4, moss_v4
  ...Object.fromEntries(Object.entries(TERRAIN_V4D).map(([k, r]) => [k + '_v4d', r])),   // MT_V4+ the frozen set v4d
  ...Object.fromEntries(Object.entries(TERRAIN_V4C).map(([k, r]) => [k + '_v4c', r])),   // MT_V4+ the frozen set v4c
  ...Object.fromEntries(Object.entries(TERRAIN_V4B).map(([k, r]) => [k + '_v4b', r])),   // MT_V4+ the frozen set v4b
  ...Object.fromEntries(Object.entries(TERRAIN_V4A).map(([k, r]) => [k + '_v4a', r])),   // MT_V4+ the frozen set v4a
};
