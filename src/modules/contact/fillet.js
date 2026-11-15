// 接地 SOIL FILLET (r7 s3 GROUND plan V2, ?ctfillet=1, DEFAULT OFF): the ground mounds a little where it meets a rock, a tree root
// or a plinth - soil washed and heaped against the object over years (the stump reference: the ground rises into the object, it
// does not meet it at a flat cut). 2-6 cm high within 10-25 cm of the contact, higher and wider on the UPHILL side (the field's
// slope side), lower against built objects. Two consumers, ONE definition:
//   filletHeight(x, z)  CPU (metres) for parity's displaced PT patch (photomode/gtarget.js and the V3 rings);
//   FILLET_GLSL         ctFillet(xz) / ctFilletNormal(xz, nW): the RT terrain NORMAL term only (matint includes it behind this
//                       switch; it reads contactAt(), i.e. tContact which the terrain already samples -> 0 extra samplers).
// The terrain geometry, collision, rain-occlusion and plant height maps never see it (no plant RNG reshuffle).
import { WATER_Y } from '../../layout.js';
const PARAMS = typeof location !== 'undefined' ? new URLSearchParams(location.search) : new URLSearchParams('');
// ONE switch per feature group (client 11-10): the fillet is part of the junction - on wherever ?ctjunction is (its restore switch);
// ?ctfillet=<h k>,<w k>,<built k> only tunes it
export const FILLET_ON = PARAMS.has('ctjunction') && PARAMS.get('ctjunction') !== '0';
// ?ctfillet=<height k>,<width k>,<built k>  (default 1.5,1.2,.15)
// 11-10 look review: the mound must read as SHAPE - default height x1.5 (3-9 cm), width x1.2 (18-38 cm)
// built k .15 (parity 11-10, V1 site A): stepping-stone plates stand only 3-4 cm proud; at .5 the mound (11-28 mm, 56 uphill) reached
// their tops in the displaced PT ground. .15 = 3-8 mm against paving, steps and plinths (set stone, not heaped soil)
export const FQ = (() => { const a = (PARAMS.get('ctfillet') || '').split(',').map(Number); return [1.5, 1.2, 0.15].map((d, i) => (Number.isFinite(a[i]) && a[i] >= 0 && (i > 0 || a[i] > 0) ? a[i] : d)); })();

// integer hash value noise, the same bits in JS and GLSL (independent of junction.js uniforms)
function hash2(x, z) {
  let h = (Math.imul((x + 32768) >>> 0, 0x8da6b343) ^ Math.imul((z + 32768) >>> 0, 0xd8163841) ^ 0x5bd1e995) >>> 0;
  h ^= h >>> 16; h = Math.imul(h, 0x7feb352d) >>> 0; h ^= h >>> 15; h = Math.imul(h, 0x846ca68b) >>> 0; h ^= h >>> 16;
  return (h >>> 8) / 16777216;
}
function vnoise(x, z) {
  const ix = Math.floor(x), iz = Math.floor(z), s = (t) => t * t * (3 - 2 * t), fx = s(x - ix), fz = s(z - iz);
  const a = hash2(ix, iz), b = hash2(ix + 1, iz), c = hash2(ix, iz + 1), d = hash2(ix + 1, iz + 1);
  return (a + (b - a) * fx) + ((c + (d - c) * fx) - (a + (b - a) * fx)) * fz;
}
const sm = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/** fillet height (m) from contact-field values: nat / built distance (m), side (-1 downhill .. +1 uphill) */
export function filletFromField(x, z, nat, built, side, thick, hgt) {
  if (!(built > 0.005)) return 0;   // ON a built footprint (slab, step, pavilion floor, plinth): never a mound
  const n1 = vnoise(x * 4.0, z * 4.0), n2 = vnoise(x * 2.3 + 17.1, z * 2.3 - 5.3), n3 = vnoise(x * 11.0 + 3.7, z * 11.0 + 9.1);
  const up = Math.max(side, 0);
  const one = (d, k) => {
    if (!(d > 0) || d > 0.4) return 0;
    const A = (0.02 + 0.03 * up + 0.01 * n1) * FQ[0] * k;
    const W = (0.15 + 0.10 * n2 + 0.07 * up) * FQ[1];
    return A * Math.pow(1 - sm(0, W, d), 1.5) * (0.75 + 0.5 * n3);
  };
  // thick (m, the fine window only: CPU / PT geometry): the natural mound is at most a third of the piece it leans on, none for pieces
  // under 3 cm (thin surface roots, cobbles: a soil ridge would bury them). Unknown (the 5 cm field, RT) -> no cap
  let fn = one(nat, 1);
  if (Number.isFinite(thick)) fn = Math.min(fn, (thick / 3) * sm(0.03, 0.08, thick));
  // G10 (parity 11-11 pond bank cone): never higher than half the visible height of the piece it leans on (field.js refine dH)
  if (Number.isFinite(hgt)) fn = Math.min(fn, 0.5 * hgt);
  return Math.max(fn, one(built, FQ[2]) * sm(0, 0.05, built));
}
/** the water line (planner 11-10): no fillet where the ground is below the pond surface + 2 cm, full from + 5 cm */
export const filletWater = (y) => sm(WATER_Y + 0.02, WATER_Y + 0.05, y);
/** CPU: the fillet at (x, z) from the live contact field (0 before the field is built) */
export function filletHeight(CONTACT, x, z) {
  if (!CONTACT || !CONTACT.ready) return 0;
  const L = CONTACT._ctx?.layout, gh = CONTACT._ctx?.registry?.terrain?.heightAt || L?.groundHeight;
  const kw = gh ? filletWater(gh(x, z)) : 1;
  if (kw <= 0) return 0;
  const c = CONTACT.atFine ? CONTACT.atFine(x, z) : CONTACT.at(x, z);   // the 1 cm window after CONTACT.refine(rect), the 5 cm field elsewhere
  return kw * filletFromField(x, z, c.nat, c.built, c.side, c.thick, c.hgt);
}

/** GLSL (needs CONTACT_GLSL's contactAt above it): height + the perturbed world normal (finite differences, 2 extra taps) */
export const FILLET_GLSL = /* glsl */`
uniform vec3 uFlQ;   // height k, width k, built k
uniform float uFlW;  // the pond surface y (no fillet below it + 2 cm)
float ctFlHash( ivec2 c ) {
  uint h = ( uint( c.x + 32768 ) * 0x8da6b343u ) ^ ( uint( c.y + 32768 ) * 0xd8163841u ) ^ 0x5bd1e995u;
  h ^= h >> 16; h *= 0x7feb352du; h ^= h >> 15; h *= 0x846ca68bu; h ^= h >> 16;
  return float( h >> 8 ) * ( 1.0 / 16777216.0 );
}
float ctFlNoise( vec2 p ) {
  vec2 i = floor( p ), f = p - i; f = f * f * ( 3.0 - 2.0 * f ); ivec2 c = ivec2( i );
  float a = ctFlHash( c ), b = ctFlHash( c + ivec2( 1, 0 ) ), d = ctFlHash( c + ivec2( 0, 1 ) ), e = ctFlHash( c + ivec2( 1, 1 ) );
  return mix( mix( a, b, f.x ), mix( d, e, f.x ), f.y );
}
float ctFlOne( float d, float k, float up, vec2 xz ) {
  if ( !( d > 0.0 ) || d > 0.4 ) return 0.0;
  float n1 = ctFlNoise( xz * 4.0 ), n2 = ctFlNoise( xz * 2.3 + vec2( 17.1, -5.3 ) ), n3 = ctFlNoise( xz * 11.0 + vec2( 3.7, 9.1 ) );
  float A = ( 0.02 + 0.03 * up + 0.01 * n1 ) * uFlQ.x * k;
  float W = ( 0.15 + 0.10 * n2 + 0.07 * up ) * uFlQ.y;
  return A * pow( 1.0 - smoothstep( 0.0, W, d ), 1.5 ) * ( 0.75 + 0.5 * n3 );
}
// RT: NO footprint gate (G7 frame 01: the hard cut at a BURIED built footprint drew a staircase of 5 cm texels as dark normal lines).
// The RT fillet is a normal term only, and terrain under real paving is hidden by it; the CPU twin (PT geometry) keeps its gate
float ctFillet( vec2 xz ) {
  vec4 ct = contactAt( xz );
  float up = max( ct.b, 0.0 );
  return max( ctFlOne( ct.r, 1.0, up, xz ), ctFlOne( ct.g, uFlQ.z, up, xz ) * smoothstep( 0.0, 0.05, ct.g ) );
}
// G10 (frame 01 RT + PT guard, 11-11): the NORMAL's height HOLDS the foot value inside a footprint. The 5 cm field still counts
// buried rock / slabs as footprint, and the mound fell to 0 at that footprint's stepped edge: a slope cliff drawn as thin stepped
// dark lines on visible soil. Inside a real footprint the ground is hidden anyway; the damp darkening keeps ctFillet.
float ctFilletN( vec2 xz ) {
  vec4 ct = contactAt( xz );
  float up = max( ct.b, 0.0 );
  return max( ctFlOne( max( ct.r, 1e-4 ), 1.0, up, xz ), ctFlOne( max( ct.g, 1e-4 ), uFlQ.z, up, xz ) );
}
// the world normal with the fillet's slope added (the terrain geometry itself is unchanged)
vec3 ctFilletNormal( vec2 xz, vec3 nW ) {
  const float e = 0.02;
  float h0 = ctFilletN( xz );
  if ( h0 <= 1e-5 && ctFilletN( xz + vec2( 0.06, 0.0 ) ) <= 1e-5 && ctFilletN( xz + vec2( 0.0, 0.06 ) ) <= 1e-5 ) return nW;
  float hx = ctFilletN( xz + vec2( e, 0.0 ) ), hz = ctFilletN( xz + vec2( 0.0, e ) );
  // x1.6: RT has no silhouette for the mound (the terrain mesh is unchanged), so its slope is shaded a little steeper; the PT
  // patch displaces the real surface instead
  return normalize( nW - 1.6 * vec3( ( hx - h0 ) / e, 0.0, ( hz - h0 ) / e ) );
}
// the same with the water line (the terrain fragment's own world position): prefer this one
vec3 ctFilletNormal( vec3 wp, vec3 nW ) {
  float kw = smoothstep( uFlW + 0.02, uFlW + 0.05, wp.y );
  return kw <= 0.0 ? nW : normalize( mix( nW, ctFilletNormal( wp.xz, nW ), kw ) );
}
`;
/** the same text under the name used in the plan (the RT terrain NORMAL term) */
export const FILLET_NORMAL_GLSL = FILLET_GLSL;
/** shared uniform object for materials that include FILLET_GLSL */
export const FILLET_UNIFORMS = { uFlQ: { value: [FQ[0], FQ[1], FQ[2]] }, uFlW: { value: WATER_Y } };
