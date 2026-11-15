// lookdev/litter_fix.js — r7 s3 matint (planner 11-11): the DEFAULT leaf-litter tile without the 'dried mud plate' mosaic, as its own
// small change. NOT the default yet: pick it with ?mtvar=litter:p (terrain/matpack.js via lookdev/terrain_variants.js); the default
// tile (terrain_recipes.js T_LITTER) is untouched until the planner flips it after a before | after at client frame 02.
//
// What was wrong (parity's ticket B crops at the stepping stones, and the 1024 tile): every leaf of T_LITTER is .2 - .3 mm thick and
// CUPPED UPWARD (bend + .3 .. 1.6 mm), so its rim is the highest part = a 1 - 2 mm cliff all round = a ridge in the normal and a dark
// occlusion line; the interiors are flat and nearly one colour, and three dense passes pave the whole tile -> a mosaic of flat plates
// with dark outlines. The same change is in the frozen v4 set v4b (terrain_v4b.js, leavesV4 / litterLookV4): keep the two in step.
//   leaves   65 % lie DOMED (crown .6 - 1.4 mm, edges coming down to the ground: no cliff, no outline), the rest mildly cupped
//            (+ .2 .. .9 mm); all sunk .1 - .9 of their height into the bed (edges under the crumbs); per-slot chance .85 / .75 / .50
//            -> .36 / .28 / .22 = a litter of leaves with soil between, not a pavement
//   no flat polygon 'leaf bits'
//   look     per-leaf value spread x .78 .. 1.3, leaf occlusion exponent .9 -> .5 (a soft foot, no black rim)
import { F } from './recipes.js';
import { T_LITTER } from './terrain_recipes.js';

const leavesFix = (name, cells, per, prob, rlo, rhi, bury) => ({ name, scatter: { cells, per, reach: 2, glsl: /* glsl */`
bool spawn( ivec2 cell, int k, inout El e ) {
  ivec2 c2 = cell * ${per} + k;
  if ( rnd( c2, 1u ) > ${F(prob)} ) return false;
  e.c = 0.5 + ( rnd2( c2, 2u ) - 0.5 ) * 0.9; e.rot = rnd( c2, 5u ) * TAU;
  float sp = rnd( c2, 14u );
  e.shape = SH_LEAF;
  e.r = mix( ${F(rlo)}, ${F(rhi)}, pow( rnd( c2, 3u ), 1.3 ) ) * ( sp < 0.2 ? 0.55 : 1.0 );
  e.asp = sp < 0.2 ? mix( 3.5, 5.0, rnd( c2, 6u ) ) : sp < 0.75 ? mix( 1.7, 2.4, rnd( c2, 6u ) ) : mix( 1.2, 1.5, rnd( c2, 6u ) );
  bool dome = rnd( c2, 16u ) < 0.65;
  e.hgt = dome ? mix( 0.0006, 0.0014, rnd( c2, 4u ) ) : mix( 0.00025, 0.0004, rnd( c2, 4u ) );
  e.bend = dome ? - e.hgt * mix( 0.6, 0.9, rnd( c2, 7u ) ) : mix( 0.0002, 0.0009, rnd( c2, 7u ) );
  e.stiff = 0.45; e.bury = mix( ${F(bury[0])}, ${F(bury[1])}, rnd( c2, 8u ) ); e.rough = 0.0;
  e.cls = 4.0; e.tone = rnd( c2, 9u ); e.extra = rnd( c2, 10u );
  return true;
}` } });
// per-slot chances of the three leaf passes: T_LITTER has .85 / .75 / .50 (a closed pavement of leaves). 'p' = .36 / .28 / .22 (as v4b: a litter of
// leaves, soil between); 'q' = .60 / .50 / .35 (denser: closer to the old amount of leaves, for the planner's choice - the SHAPE fix is the same)
const leavesSet = (p1, p2, p3) => ({
  'leaves 1': leavesFix('leaves 1', 12, 3, p1, 0.012, 0.024, [0.3, 0.9]),
  'leaves 2': leavesFix('leaves 2', 12, 3, p2, 0.011, 0.022, [0.1, 0.6]),
  'leaves 3': leavesFix('leaves 3', 12, 2, p3, 0.01, 0.02, [0.0, 0.3]),
});
const LEAVES = leavesSet(0.36, 0.28, 0.22), LEAVES_Q = leavesSet(0.6, 0.5, 0.35);
// the litter BED (11-11): T_LITTER's 'crumbs' are a 3 - 6 mm lump in nearly every 13 mm cell, .4 - .7 r proud. Under the old leaf pavement they were
// hidden; between sparser leaves they read as a regular field of bumps, each with a dark crescent (parity's v4b frame at 3 x). Here: loose groups
// only (a low-frequency gate), lower and more sunk = a calm bed with a few crumb patches
const litterBed = (st) => {
  const a = 'bool spawn( ivec2 cell, int k, inout El e ) {', b = 'e.hgt = e.r * mix( 0.4, 0.7, rnd( c2, 4u ) );', c = 'e.bury = mix( 0.15, 0.45, rnd( c2, 7u ) );';
  const gl = st.scatter.glsl;
  for (const k of [a, b, c]) if (gl.split(k).length !== 2) console.warn('[litter] bed anchor not found once:', k.slice(0, 40));
  return { ...st, scatter: { ...st.scatter, glsl: gl.replace(a, a + String.fromCharCode(10) + '  if ( fbm( cellUv( cell, vec2( 0.5 ) ), 5, 3, 57u ) < 0.08 && rnd( cell * 37 + k, 97u ) > 0.1 ) return false;   // crumbs in loose groups, calm fines between')
    .replace(b, 'e.hgt = e.r * mix( 0.25, 0.45, rnd( c2, 4u ) );').replace(c, 'e.bury = mix( 0.35, 0.75, rnd( c2, 7u ) );') } };
};
const lookFix = (s) => {
  const a = '    col *= 0.88 + 0.24 * v;', b = '  col *= pow( ao.r, 0.9 ) * ( 0.85 + 0.15 * ao.g );';
  for (const k of [a, b]) if (s.split(k).length !== 2) console.warn('[litter_fix] look anchor not found once:', k.slice(0, 40));
  return s.replace(a, '    col *= ( 0.88 + 0.24 * v ) * mix( 0.78, 1.3, fract( t * 7.31 + x * 3.17 ) );   // leaves differ in value (one-tone plates)')
    .replace(b, '  col *= pow( ao.r, c == 4 ? 0.5 : 0.9 ) * ( 0.85 + 0.15 * ao.g );   // a soft foot under a leaf, no black rim');
};

export const T_LITTER_FIX = {
  ...T_LITTER, name: 'mt_litter_p', label: '落叶堆积 (去板块)',
  steps: T_LITTER.steps.filter((s) => s.name !== 'leaf bits').map((s) => (s.name === 'crumbs' ? litterBed(s) : LEAVES[s.name] || s)),
  look: lookFix(T_LITTER.look),
};
export const T_LITTER_FIX_Q = {
  ...T_LITTER, name: 'mt_litter_q', label: '落叶堆积 (去板块, 较密)',
  steps: T_LITTER.steps.filter((st) => st.name !== 'leaf bits').map((st) => (st.name === 'crumbs' ? litterBed(st) : LEAVES_Q[st.name] || st)),
  look: lookFix(T_LITTER.look),
};
