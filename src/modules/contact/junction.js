// 接地 JUNCTION (r7 s3 GROUND step 3, ?ctjunction=1, DEFAULT OFF): the RVT-style object / ground blend weight (UE5 Runtime Virtual
// Texture stump tutorial): a stone / plinth / tree base takes on the GROUND's own material (albedo, roughness, normal,
// AO, height) where it meets the ground, so the soil texture continues onto it instead of stopping at a cut line.
// This file is the ONLY definition of the blend weight: the RT stone shader (rockery/material.js), the bark (matint) and the path
// tracer (parity groundpt.js) include the SAME text and the same per-class table, so the two renderers cannot drift.
//   alpha = saturate((band - h) / hardness)                      UE: saturate((objZ - groundH + objH - objH x falloff) / hardness)
//         x saturate(nUp x side + floor)                         UE: the Side_remover (top-down ground texture stretches on walls)
//         x (1 + noise x (n - .5) x 2)                           a world-space breakup, no straight band
// h = surface y - ground y at the same xz (m), nUp = the WORLD normal's y. Materials opt in with userData.pmJunction = { cls }.
// Nothing imports this module on default pages; the tables / GLSL are inert until a material includes them.
import * as THREE from 'three';

const PARAMS = typeof location !== 'undefined' ? new URLSearchParams(location.search) : new URLSearchParams('');
export const JUNCTION_ON = PARAMS.has('ctjunction') && PARAMS.get('ctjunction') !== '0';

/** class ids (row in the tables) */
export const JUNCTION_CLASS = { taihu: 0, yellow: 1, granite: 2, plinth: 3, tree: 4, crevice: 5 };
/**
 * per class: P = [band m, hardness m, side remover, noise amplitude], Q = [noise scale /m, side floor, cavity gain, spare].
 * Starting values (to tune on c_box1Z / c_box1Near / c_hillRockZ / c_hillPavZ):
 *   taihu / feature  soil climbs crevices and up-facing ledges; yellow (黄石) blockier, sharper foot; granite on soil (apron kerb,
 *   steps) a thin dirty foot; plinth / column base on paving: almost nothing (the library grime keeps that); tree base: ref 02 stump.
 */
// 11-10 look review (planner, ref 02 stump): the band must be PLAINLY visible - 8-25 cm up the object (the material scales P.x
// with stone size), ~1 at the contact, a broken upper edge (3 noise octaves, a sharper hardness), and it CLIMBS vertical faces near
// the contact (Q.w 'foot climb': the slope gate opens over the lowest part of the band whatever the normal; it was ~.15 on a
// vertical foot, which is why G6 looked unchanged)
const TABLE = {
  // G7 (planner): hardness ~doubled -> a feathered upper edge (smooth ramp below), the band is a CAP (noise only lowers it)
  taihu:   { P: [0.16, 0.08, 1.6, 0.75], Q: [9, 0.15, 0.8, 1.0] },
  yellow:  { P: [0.12, 0.07, 1.8, 0.65], Q: [7, 0.10, 0.6, 1.0] },
  granite: { P: [0.05, 0.035, 2.5, 0.45], Q: [14, 0.0, 0.3, 0.5] },
  plinth:  { P: [0.015, 0.01, 3.0, 0.3], Q: [20, 0.0, 0.2, 0] },
  tree:    { P: [0.22, 0.1, 1.2, 0.75], Q: [6, 0.25, 0.9, 1.0] },
  // ROCK JOINS (?ctjoin): a stone-stone seam that cannot hold soil; h = the ROCK-ROCK distance, no slope gate (side remover 0,
  // floor 1): 5-8 cm of dark grit / damp crevice material, deeper in the stone's own hollows
  crevice: { P: [0.02, 0.012, 0.0, 0.5], Q: [11, 1.0, 0.6, 0] },   // G7 (planner): a NARROW line, 1-3 cm
};
// ?ctjnp=<cls>:<band>,<hard>,<side>,<noise>[;<cls>:...]  (tuning on a page; unknown classes ignored)
for (const part of (PARAMS.get('ctjnp') || '').split(';').filter(Boolean)) {
  const [k, v] = part.split(':'); const a = (v || '').split(',').map(Number);
  if (TABLE[k]) TABLE[k].P = TABLE[k].P.map((d, i) => (Number.isFinite(a[i]) ? a[i] : d));
}
export const JUNCTION_TABLE = TABLE;
const ORDER = Object.keys(JUNCTION_CLASS).sort((a, b) => JUNCTION_CLASS[a] - JUNCTION_CLASS[b]);
export const JUNCTION_N = ORDER.length;
/** shared uniform objects (values update in place for every material that merged them) */
export const JUNCTION_UNIFORMS = {
  uJnP: { value: ORDER.map((k) => new THREE.Vector4(...TABLE[k].P)) },
  uJnQ: { value: ORDER.map((k) => new THREE.Vector4(...TABLE[k].Q)) },
};

/** GLSL (WebGL2 / GLSL ES 3.00): declarations + ctJnNoise + ctJunction. Integer hash -> identical values in RT and PT. */
export const JUNCTION_GLSL = /* glsl */`
uniform vec4 uJnP[ ${JUNCTION_N} ];
uniform vec4 uJnQ[ ${JUNCTION_N} ];
float ctJnHash( ivec3 c ) {
  uint h = ( uint( c.x + 32768 ) * 0x8da6b343u ) ^ ( uint( c.y + 32768 ) * 0xd8163841u ) ^ ( uint( c.z + 32768 ) * 0xcb1ab31fu );
  h ^= h >> 16; h *= 0x7feb352du; h ^= h >> 15; h *= 0x846ca68bu; h ^= h >> 16;
  return float( h >> 8 ) * ( 1.0 / 16777216.0 );
}
// trilinear value noise 0..1 (smooth), world space
float ctJnNoise( vec3 p ) {
  vec3 i = floor( p ), f = p - i; f = f * f * ( 3.0 - 2.0 * f );
  ivec3 c = ivec3( i );
  float a = ctJnHash( c ), b = ctJnHash( c + ivec3( 1, 0, 0 ) ), d = ctJnHash( c + ivec3( 0, 1, 0 ) ), e = ctJnHash( c + ivec3( 1, 1, 0 ) );
  float a2 = ctJnHash( c + ivec3( 0, 0, 1 ) ), b2 = ctJnHash( c + ivec3( 1, 0, 1 ) ), d2 = ctJnHash( c + ivec3( 0, 1, 1 ) ), e2 = ctJnHash( c + ivec3( 1, 1, 1 ) );
  return mix( mix( mix( a, b, f.x ), mix( d, e, f.x ), f.y ), mix( mix( a2, b2, f.x ), mix( d2, e2, f.x ), f.y ), f.z );
}
/**
 * the junction weight 0..1 (1 = fully ground material). h: surface y - ground y (m); nUp: world normal y; wp: world position;
 * cls: class row. cav: the surface's own cavity 0 (open) .. 1 (deep hollow): soil fills the hollows first (height-based edge).
 */
float ctJunction( float h, float nUp, vec3 wp, int cls, float cav ) {
  vec4 P = uJnP[ cls ], Q = uJnQ[ cls ];
  float n = ctJnNoise( wp * Q.x ) * 0.55 + ctJnNoise( wp * Q.x * 2.7 + 13.1 ) * 0.3 + ctJnNoise( wp * Q.x * 7.3 - 5.7 ) * 0.15;
  float band = P.x * ( 1.0 + P.w * ( n - 0.5 ) * 1.6 ) + Q.z * cav * P.x;          // the band edge wanders and breaks; hollows hold soil higher
  // G7 (frame 01): the TOP of a low stone set into a bank sits close to the buried bank height, so the full band covered whole tops.
  // On up-facing faces soil only laps over the rim: band x .2 there, and the foot climb is for vertical feet only
  float tp = smoothstep( 0.55, 0.9, nUp );
  band = min( band, P.x * ( 1.0 + 0.5 * Q.z * cav ) );   // G7: the class band is a CAP (8-25 cm with the material's size scale)
  band *= 1.0 - 0.8 * tp;
  float a = smoothstep( 0.0, 1.0, ( band - h ) / max( P.y, 1e-3 ) );   // feathered edge
  float s = clamp( nUp * P.z + Q.y + Q.w * ( 1.0 - tp ) * ( 1.0 - clamp( h / max( band * 0.7, 1e-3 ), 0.0, 1.0 ) ), 0.0, 1.0 );   // foot climb
  return a * s;
}
// WET-UP band (planner 11-10, client frame 01): a stone standing in the pond is soaked a few cm above the water line - the wet top
// wanders 3-10 cm (25 cm and 8 cm noise), soft over 1.5 cm, strongest on faces that do not look up. RT: rockery/material.js (?ctjunction);
// PT: parity applies the SAME function per hit (photomode W11). 0..1
float ctWetUp( vec3 wp, float nUp, float waterY ) {
  float hW = wp.y - waterY;
  if ( hW < -0.01 || hW > 0.14 ) return 0.0;
  float n = ctJnNoise( vec3( wp.x, 0.0, wp.z ) * 4.0 + 3.1 ) * 0.7 + ctJnNoise( wp * 12.5 - 7.7 ) * 0.3;
  float top = 0.03 + 0.07 * n;
  return ( 1.0 - smoothstep( top - 0.015, top, hW ) ) * mix( 0.6, 1.0, 1.0 - clamp( nUp, 0.0, 1.0 ) );
}
`;

/**
 * SAMPLER GUARD (planner hard rule 11-09: a junction never pushes a program past MAX_TEXTURE_IMAGE_UNITS and never drops a lamp
 * shadow). After the materials have compiled: per program the active sampler uniforms minus the known VERTEX-only ones (a
 * conservative fragment count). A program that failed to link or exceeds the limit loses its junction (userData.ctJnOff ->
 * needsUpdate, the material's cache key changes, it recompiles without CT_JN), with a console line. `extra` = the samplers a
 * richer junction level would add (mtGroundAt: 2): userData.ctJnRoom says whether it fits. entries: [{ mat, vertexOnly: [names] }]
 */
export function junctionGuard(renderer, entries, extra = 2) {
  const gl = renderer.getContext(), MAX = gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS), rep = {};
  const ST = [gl.SAMPLER_2D, gl.SAMPLER_CUBE, gl.SAMPLER_2D_SHADOW, gl.SAMPLER_2D_ARRAY, gl.SAMPLER_3D, gl.SAMPLER_2D_ARRAY_SHADOW, gl.INT_SAMPLER_2D, gl.UNSIGNED_INT_SAMPLER_2D];
  for (const { mat, vertexOnly = [] } of entries) {
    if (!mat) continue;
    const cp = renderer.properties.get(mat)?.currentProgram;
    if (!cp || !cp.program) { rep[mat.name] = 'not compiled'; continue; }
    const linked = !!gl.getProgramParameter(cp.program, gl.LINK_STATUS);
    let frag = 0; const n = linked ? gl.getProgramParameter(cp.program, gl.ACTIVE_UNIFORMS) : 0;
    for (let i = 0; i < n; i++) { const u = gl.getActiveUniform(cp.program, i); if (u && ST.includes(u.type) && !vertexOnly.includes(u.name.replace(/\[0\]$/, ''))) frag += u.size; }
    mat.userData.ctJnRoom = linked && frag + extra <= MAX;
    if ((!linked || frag > MAX) && mat.userData.ctJnLvl === 2) {   // the richer level failed: back to the stub, never to a hole
      mat.userData.ctJnLvl = 1; mat.needsUpdate = true;
      console.warn('[contact] junction level 2 -> 1 for ' + mat.name + ' (sampler guard)', { linked, frag, MAX });
    } else if ((!linked || frag > MAX) && !mat.userData.ctJnOff) {
      mat.userData.ctJnOff = true; mat.needsUpdate = true;
      console.warn('[contact] junction OFF for ' + mat.name + ' (sampler guard)', { linked, frag, MAX });
    }
    rep[mat.name] = { frag, MAX, linked, jn: !mat.userData.ctJnOff, room: mat.userData.ctJnRoom };
  }
  console.log('[contact] junction guard ' + JSON.stringify(rep));
  return rep;
}

/** JS twin of ctJunction (same maths, for CPU placement and tests) */
function hash3(x, y, z) {
  let h = (Math.imul((x + 32768) >>> 0, 0x8da6b343) ^ Math.imul((y + 32768) >>> 0, 0xd8163841) ^ Math.imul((z + 32768) >>> 0, 0xcb1ab31f)) >>> 0;
  h ^= h >>> 16; h = Math.imul(h, 0x7feb352d) >>> 0; h ^= h >>> 15; h = Math.imul(h, 0x846ca68b) >>> 0; h ^= h >>> 16;
  return (h >>> 8) / 16777216;
}
export function jnNoise(x, y, z) {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
  const s = (t) => t * t * (3 - 2 * t), fx = s(x - ix), fy = s(y - iy), fz = s(z - iz), L = (a, b, t) => a + (b - a) * t;
  const c = (dx, dy, dz) => hash3(ix + dx, iy + dy, iz + dz);
  return L(L(L(c(0, 0, 0), c(1, 0, 0), fx), L(c(0, 1, 0), c(1, 1, 0), fx), fy), L(L(c(0, 0, 1), c(1, 0, 1), fx), L(c(0, 1, 1), c(1, 1, 1), fx), fy), fz);
}
/** JS twin of ctWetUp (the wet-up band at the pond line) */
export function wetUp(wp, nUp, waterY) {
  const hW = wp[1] - waterY;
  if (hW < -0.01 || hW > 0.14) return 0;
  const n = jnNoise(wp[0] * 4 + 3.1, 3.1, wp[2] * 4 + 3.1) * 0.7 + jnNoise(wp[0] * 12.5 - 7.7, wp[1] * 12.5 - 7.7, wp[2] * 12.5 - 7.7) * 0.3;
  const top = 0.03 + 0.07 * n, ss = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  return (1 - ss(top - 0.015, top, hW)) * (0.6 + 0.4 * (1 - Math.min(1, Math.max(0, nUp))));
}
export function jnWeight(h, nUp, wp, cls, cav = 0) {
  const { P, Q } = TABLE[ORDER[cls]];
  const n = jnNoise(wp[0] * Q[0], wp[1] * Q[0], wp[2] * Q[0]) * 0.55 + jnNoise(wp[0] * Q[0] * 2.7 + 13.1, wp[1] * Q[0] * 2.7 + 13.1, wp[2] * Q[0] * 2.7 + 13.1) * 0.3
    + jnNoise(wp[0] * Q[0] * 7.3 - 5.7, wp[1] * Q[0] * 7.3 - 5.7, wp[2] * Q[0] * 7.3 - 5.7) * 0.15;
  const tq = Math.min(1, Math.max(0, (nUp - 0.55) / 0.35)), tp = tq * tq * (3 - 2 * tq);   // up-facing: soil only laps over the rim
  const band = Math.min(P[0] * (1 + P[3] * (n - 0.5) * 1.6) + Q[2] * cav * P[0], P[0] * (1 + 0.5 * Q[2] * cav)) * (1 - 0.8 * tp);
  const a0 = Math.min(1, Math.max(0, (band - h) / Math.max(P[1], 1e-3))), a = a0 * a0 * (3 - 2 * a0);
  const sd = Math.min(1, Math.max(0, nUp * P[2] + Q[1] + Q[3] * (1 - tp) * (1 - Math.min(1, Math.max(0, h / Math.max(band * 0.7, 1e-3))))));
  return a * sd;
}
