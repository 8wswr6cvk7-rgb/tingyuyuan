// terrain/ground.js — terrain meshes (fine garden tile + coarse neighbourhood rings) and the
// layered ground material (soil / moss / mud / pond silt / gravel, height-blended, world-space UVs).
import * as THREE from 'three';
import { occGlsl } from './occ.js';
import { CONTACT_UNIFORMS, CONTACT_GLSL, CONTACT_GROUND_GLSL } from '../contact/field.js';
import { FILLET_ON, FILLET_NORMAL_GLSL, FILLET_UNIFORMS } from '../contact/fillet.js';   // CT_FILLET+ (contact's ?ctfillet; no imports of its own)
import { smoothstep, clamp, noise } from '../../core/util.js';

export const TILE = { minX: -28.5, maxX: 28.5, minZ: -22.5, maxZ: 22.5 };

// ------------------------------------------------------------------ coarse scalar grids (for masks)
export class ScalarGrid {
  constructor(x0, x1, z0, z1, step, fn) {
    this.x0 = x0; this.z0 = z0; this.step = step;
    this.nx = Math.ceil((x1 - x0) / step) + 1; this.nz = Math.ceil((z1 - z0) / step) + 1;
    this.d = new Float32Array(this.nx * this.nz);
    for (let j = 0; j < this.nz; j++) for (let i = 0; i < this.nx; i++) this.d[j * this.nx + i] = fn(x0 + i * step, z0 + j * step);
  }
  at(x, z) {
    const fx = clamp((x - this.x0) / this.step, 0, this.nx - 1.001), fz = clamp((z - this.z0) / this.step, 0, this.nz - 1.001);
    const i = Math.floor(fx), j = Math.floor(fz), tx = fx - i, tz = fz - j, d = this.d, n = this.nx;
    const a = d[j * n + i], b = d[j * n + i + 1], c = d[(j + 1) * n + i], e = d[(j + 1) * n + i + 1];
    return (a * (1 - tx) + b * tx) * (1 - tz) + (c * (1 - tx) + e * tx) * tz;
  }
}

// ------------------------------------------------------------------ outer ground height
/** distance outside the garden rectangle (0 inside) */
const outsideDist = (x, z) => Math.hypot(Math.max(0, Math.abs(x) - 28.5), Math.max(0, Math.abs(z) - 22.5));
export function outerHeight(x, z) {
  const d = outsideDist(x, z);
  if (d < 6.5) return 0;
  // gentle field undulation, vanishing at the near/far ring seam (box 64.5 x 58.5)
  const box = Math.max(Math.abs(x) - 64.5, Math.abs(z) - 58.5);
  const seam = 1 - smoothstep(-3.0, 0.0, Math.abs(box) * -1 + 0) * 0; // (kept continuous; seam handled by equal sampling)
  void seam;
  // houses of the walls module stand on y=0 out to ~165 m: keep the field nearly flat there
  let h = 0.05 * noise.fbm2(x * 0.045, z * 0.045, 3) * smoothstep(6.5, 14, d);
  // distant low hills to give the misty horizon a silhouette
  const R = Math.hypot(x, z);
  if (R > 185) {
    const t = smoothstep(185, 255, R);
    const ridge = 0.5 + 0.5 * noise.fbm2(x * 0.0048 + 11.3, z * 0.0048 - 4.1, 3);
    h += t * (3 + 22 * ridge * ridge);
  }
  return h;
}

// ------------------------------------------------------------------ grid mesh helper
function gridGeometry(xs, zs, heightFn, maskFn, skipCell) {
  const nx = xs.length, nz = zs.length;
  const pos = new Float32Array(nx * nz * 3), mA = new Float32Array(nx * nz * 4);
  for (let j = 0; j < nz; j++) gridRow(j, xs, zs, heightFn, maskFn, pos, mA);
  return gridFinish(xs, zs, pos, mA, skipCell);
}
function gridRow(j, xs, zs, heightFn, maskFn, pos, mA) {
  const nx = xs.length;
  for (let i = 0; i < nx; i++) {
    const k = j * nx + i, x = xs[i], z = zs[j];
    const y = heightFn(x, z);
    pos[k * 3] = x; pos[k * 3 + 1] = y; pos[k * 3 + 2] = z;
    const m = maskFn(x, z, y);
    mA[k * 4] = m[0]; mA[k * 4 + 1] = m[1]; mA[k * 4 + 2] = m[2]; mA[k * 4 + 3] = m[3];
  }
}
/** r5: the same grid, giving the main thread back every ~70 ms of rows (no long task on a cold load) */
async function gridGeometryAsync(xs, zs, heightFn, maskFn, skipCell, yieldFn) {
  const nx = xs.length, nz = zs.length;
  const pos = new Float32Array(nx * nz * 3), mA = new Float32Array(nx * nz * 4);
  let t = performance.now();
  for (let j = 0; j < nz; j++) {
    gridRow(j, xs, zs, heightFn, maskFn, pos, mA);
    if (yieldFn && performance.now() - t > 70) { await yieldFn(); t = performance.now(); }
  }
  return gridFinish(xs, zs, pos, mA, skipCell);
}
function gridFinish(xs, zs, pos, mA, skipCell) {
  const nx = xs.length, nz = zs.length;
  const idx = [];
  for (let j = 0; j < nz - 1; j++) for (let i = 0; i < nx - 1; i++) {
    if (skipCell && skipCell(xs[i], xs[i + 1], zs[j], zs[j + 1])) continue;
    const a = j * nx + i, b = a + 1, c = a + nx, d = c + 1;
    // choose the diagonal along the smaller height difference (fewer folds on banks)
    const ya = pos[a * 3 + 1], yb = pos[b * 3 + 1], yc = pos[c * 3 + 1], yd = pos[d * 3 + 1];
    if (Math.abs(ya - yd) < Math.abs(yb - yc)) idx.push(a, c, d, a, d, b); else idx.push(a, c, b, b, c, d);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('aMask', new THREE.BufferAttribute(mA, 4));
  g.setIndex(nx * nz > 65535 ? new THREE.Uint32BufferAttribute(idx, 1) : new THREE.Uint16BufferAttribute(idx, 1));
  g.computeVertexNormals();
  g.computeBoundingSphere(); g.computeBoundingBox();
  return g;
}
const clampI = (i, n) => (i < 0 ? 0 : i >= n ? n - 1 : i);
const linspace = (a, b, n) => Array.from({ length: n + 1 }, (_, i) => a + (b - a) * i / n);

/**
 * Build terrain meshes.
 * heightFn(x,z) -> y   (layout.groundHeight + local adjustments)
 * maskFn(x,z,y) -> [shore, pave, damp, outer]
 */
export async function buildTerrainMeshes(ctx, material, heightFn, maskFn) {
  const out = {};
  const Y = ctx.yield || null;
  // fine garden tile, 0.16 m
  const fx = linspace(TILE.minX, TILE.maxX, 356), fz = linspace(TILE.minZ, TILE.maxZ, 281);
  out.fine = new THREE.Mesh(await gridGeometryAsync(fx, fz, heightFn, maskFn, null, Y), material);
  if (Y) await Y();
  out.fine.name = 'terrain_fine';
  // r3b: real low spots (rain stands there): how far each vertex sits below its ~0.65 m surroundings
  {
    const g = out.fine.geometry, P = g.attributes.position.array, nx = fx.length, nz = fz.length;
    const low = new Float32Array(nx * nz);
    const H = (i, j) => P[(clampI(j, nz) * nx + clampI(i, nx)) * 3 + 1];
    const O = [[4, 0], [-4, 0], [0, 4], [0, -4], [3, 3], [-3, 3], [3, -3], [-3, -3]];   // ~0.64 m ring
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
      let a = 0; for (const [di, dj] of O) a += H(i + di, j + dj);
      low[j * nx + i] = a / 8 - P[(j * nx + i) * 3 + 1];
    }
    g.setAttribute('aLow', new THREE.BufferAttribute(low, 1));
  }
  // near ring 1 m, aligned to ±28.5 / ±22.5
  const nx = linspace(-64.5, 64.5, 129), nz = linspace(-58.5, 58.5, 117);
  const inTile = (x0, x1, z0, z1) => x0 >= TILE.minX - 1e-3 && x1 <= TILE.maxX + 1e-3 && z0 >= TILE.minZ - 1e-3 && z1 <= TILE.maxZ + 1e-3;
  const hOuter = (x, z) => outerHeight(x, z);
  if (Y) await Y();
  out.near = new THREE.Mesh(await gridGeometryAsync(nx, nz, hOuter, maskFn, inTile, Y), material);
  out.near.name = 'terrain_near';
  // far ring (non-uniform so its hole matches the near ring)
  const E = 260;
  const fxs = [...linspace(-E, -64.5, 44).slice(0, -1), ...linspace(-64.5, 64.5, 32), ...linspace(64.5, E, 44).slice(1)];
  const fzs = [...linspace(-E, -58.5, 44).slice(0, -1), ...linspace(-58.5, 58.5, 28), ...linspace(58.5, E, 44).slice(1)];
  const inNear = (x0, x1, z0, z1) => x0 >= -64.5 - 1e-3 && x1 <= 64.5 + 1e-3 && z0 >= -58.5 - 1e-3 && z1 <= 58.5 + 1e-3;
  if (Y) await Y();
  out.far = new THREE.Mesh(await gridGeometryAsync(fxs, fzs, hOuter, maskFn, inNear, Y), material);
  out.far.name = 'terrain_far';
  return out;
}

/** Walkable proxy of the garden ground (coarser). */
export function buildTerrainProxy(heightFn, step = 0.4) {
  const xs = linspace(TILE.minX, TILE.maxX, Math.round((TILE.maxX - TILE.minX) / step));
  const zs = linspace(TILE.minZ, TILE.maxZ, Math.round((TILE.maxZ - TILE.minZ) / step));
  const g = gridGeometry(xs, zs, heightFn, () => [0, 0, 0, 0]);
  g.deleteAttribute('aMask'); g.deleteAttribute('normal');
  return new THREE.Mesh(g);
}

// ------------------------------------------------------------------ material
// Own wetness (no library patch): the pond floor below WATER_Y must stay matte silt with no rain gloss,
// puddle glints or sun specular, which the library's exposure-driven wetness cannot know about.
// Samplers: tGA, tGB (layer arrays), tNoise, uRainOccMap, uGroundReflMap = 5.
const VERT_PARS = /* glsl */`
attribute vec4 aMask;
attribute float aLow;
varying vec4 vMaskA;
varying float vLow;
varying vec3 vTW;
varying vec3 vNW;
`;
const VERT_MAIN = /* glsl */`
vMaskA = aMask;
vLow = aLow;
vTW = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;
vNW = normalize( mat3( modelMatrix ) * objectNormal );
`;
// r7 s3 GROUND step 2: the terrain layer sampling as ONE string, used by the live shader (below) and by parity's per-hit PT ground
// (photomode, MT_TEX_LOD + MT_TEX_FP) and contact's mtGroundAt: samplers tGA / tGB; TILE_* / MT_* defines from ctx.registry.terrainLayers
export const MT_LAYER_GLSL = /* glsl */`vec3 dec( vec3 c ) { return pow( c, vec3( 2.2 ) ); }
// r7 s3 matint: ?mtsoil=1 layers (terrain/matpack.js) have their own tiles; MT_* defines are injected by makeGroundMaterial
#ifdef MT_SOIL
#define TILE_S MT_TS
#define TILE_U MT_TU
#define TILE_G MT_TG
#else
#define TILE_S 2.5
#define TILE_U 2.0
#define TILE_G 1.0
#endif
#ifdef MT_TM
#define TILE_M MT_TM
#else
#define TILE_M 1.2
#endif
mat2 trot( float a ) { float c = cos( a ), s = sin( a ); return mat2( c, s, -s, c ); }
// sample a layer twice (two scales / rotations) and blend to hide tiling
#ifdef MT_TEX_LOD
float mtLod = 0.0, mtFpM = 0.001;   // GROUND step 2: the tracer's per-hit LOD / footprint (set by the caller)
#ifndef MT_TEXN
#define MT_TEXN 4096.0
#endif
#endif
#ifdef MT_PTLOD
float mtLodB = 0.0;   // r7 s3 matint ?mtptlod: PT-bake texture LOD bias (set in the map block; 0 in the live view)
#endif
void layer( float L, vec2 xz, float tile, float rotA, float bl, out vec3 alb, out float h, out vec2 n, out float r, out float ao ) {
  vec2 u1 = xz / tile;
  mat2 R = trot( rotA );
  vec2 u2 = ( R * xz ) / ( tile * 1.37 ) + vec2( 0.37, 0.61 );
#ifdef MT_STOCH
  // GROUND step 2 (?mtstoch): stochastic tiling - per cell (2 x 2 tiles, hashed per layer) a random rotation + offset of the first lookup,
  // which fades out near the cell borders where the continuous second lookup takes over
  vec2 mtSq = xz / ( tile * 2.0 ) + L * 17.31;
  vec2 mtSi = floor( mtSq ), mtSf = fract( mtSq );
  vec3 mtSh = fract( sin( vec3( dot( mtSi, vec2( 127.1, 311.7 ) ), dot( mtSi, vec2( 269.5, 183.3 ) ), dot( mtSi, vec2( 419.2, 371.9 ) ) ) ) * 43758.5453 );
  float mtSa = mtSh.x * 6.2832;
  u1 = trot( mtSa ) * u1 + mtSh.yz * 11.0;
  float mtSe = smoothstep( 0.0, 0.14, min( min( mtSf.x, 1.0 - mtSf.x ), min( mtSf.y, 1.0 - mtSf.y ) ) );
#endif
#ifdef MT_GAB
  // GROUND step 2 (?pmgroundpt pages): ONE ground array, B layers at L + MT_GBO
  #ifdef MT_TEX_LOD
    #ifdef MT_TEX_FP
  float mtL1 = log2( max( mtFpM, 1e-6 ) / ( tile / MT_TEXN ) );
    #else
  float mtL1 = mtLod;
    #endif
  float mtL2 = mtL1 - 0.454;
  vec4 a1 = textureLod( tGAB, vec3( u1, L ), mtL1 ), b1 = textureLod( tGAB, vec3( u1, L + MT_GBO ), mtL1 );
  vec4 a2 = textureLod( tGAB, vec3( u2, L ), mtL2 ), b2 = textureLod( tGAB, vec3( u2, L + MT_GBO ), mtL2 );
  #else
    #ifdef MT_PTLOD
  vec4 a1 = texture( tGAB, vec3( u1, L ), mtLodB ), b1 = texture( tGAB, vec3( u1, L + MT_GBO ), mtLodB );
  vec4 a2 = texture( tGAB, vec3( u2, L ), mtLodB ), b2 = texture( tGAB, vec3( u2, L + MT_GBO ), mtLodB );
    #else
  vec4 a1 = texture( tGAB, vec3( u1, L ) ), b1 = texture( tGAB, vec3( u1, L + MT_GBO ) );
  vec4 a2 = texture( tGAB, vec3( u2, L ) ), b2 = texture( tGAB, vec3( u2, L + MT_GBO ) );
    #endif
  #endif
#else
#ifdef MT_TEX_LOD
  // GROUND step 2 (PT per hit, no derivatives): absolute LOD per layer from the caller's footprint (MT_TEX_FP: mtFpM metres) or mtLod
  #ifdef MT_TEX_FP
  float mtL1 = log2( max( mtFpM, 1e-6 ) / ( tile / MT_TEXN ) );
  #else
  float mtL1 = mtLod;
  #endif
  float mtL2 = mtL1 - 0.454;   // the second lookup's texel is 1.37x larger
  vec4 a1 = textureLod( tGA, vec3( u1, L ), mtL1 ), b1 = textureLod( tGB, vec3( u1, L ), mtL1 );
  vec4 a2 = textureLod( tGA, vec3( u2, L ), mtL2 ), b2 = textureLod( tGB, vec3( u2, L ), mtL2 );
#else
#ifdef MT_PTLOD
  vec4 a1 = texture( tGA, vec3( u1, L ), mtLodB ), b1 = texture( tGB, vec3( u1, L ), mtLodB );
  vec4 a2 = texture( tGA, vec3( u2, L ), mtLodB ), b2 = texture( tGB, vec3( u2, L ), mtLodB );
#else
  vec4 a1 = texture( tGA, vec3( u1, L ) ), b1 = texture( tGB, vec3( u1, L ) );
  vec4 a2 = texture( tGA, vec3( u2, L ) ), b2 = texture( tGB, vec3( u2, L ) );
#endif
#endif
#endif
  vec2 n1 = b1.xy * 2.0 - 1.0, n2 = b2.xy * 2.0 - 1.0;
  n2 = trot( -rotA ) * n2;
#ifdef MT_STOCH
  n1 = trot( -mtSa ) * n1;   // the rotated lookup's tangent normal back into the layer frame
#endif
  float s1 = a1.a + ( 1.0 - bl ) * 1.2, s2 = a2.a + bl * 1.2;
#ifdef MT_STOCH
  s1 -= ( 1.0 - mtSe ) * 3.0;   // near a cell border the second lookup wins the height blend
#endif
  float m = max( s1, s2 ) - 0.15;
  float w1 = max( s1 - m, 0.0 ), w2 = max( s2 - m, 0.0 );
  float ws = w1 + w2 + 1e-5; w1 /= ws; w2 /= ws;
  alb = dec( a1.rgb ) * w1 + dec( a2.rgb ) * w2;
  h = a1.a * w1 + a2.a * w2;
  n = n1 * w1 + n2 * w2;
  r = b1.z * w1 + b2.z * w2;
  ao = b1.w * w1 + b2.w * w2;
}
// steep banks (cut / fill beside the hill flights, pond banks): sample the layer on the two vertical planes too
// and blend by the normal, so the texture keeps its true scale instead of smearing down the fall line
void sideLayer( float L, vec3 p, vec3 N, vec3 T, vec3 B, float tile, float rotA, float bl, float st,
                inout vec3 alb, inout float h, inout vec2 n, inout float r, inout float ao ) {
  vec2 pw = pow( abs( N.xz ) + 1e-3, vec2( 3.0 ) ); pw /= ( pw.x + pw.y );
  vec3 aX, aZ; float hX, hZ, rX, rZ, oX, oZ; vec2 nX, nZ;
  layer( L, p.zy + 17.3, tile, rotA, bl, aX, hX, nX, rX, oX );
  layer( L, p.xy - 9.1, tile, rotA, bl, aZ, hZ, nZ, rZ, oZ );
  vec3 gX = vec3( 0.0, nX.y, nX.x ), gZ = vec3( nZ.x, nZ.y, 0.0 );
  vec2 nT = vec2( dot( gX, T ), dot( gX, B ) ) * pw.x + vec2( dot( gZ, T ), dot( gZ, B ) ) * pw.y;
  alb = mix( alb, aX * pw.x + aZ * pw.y, st );
  h = mix( h, hX * pw.x + hZ * pw.y, st );
  n = mix( n, nT, st );
  r = mix( r, rX * pw.x + rZ * pw.y, st );
  ao = mix( ao, oX * pw.x + oZ * pw.y, st );
}
#ifdef MT_FILM
// GROUND V2 (?mtfilm) two-layer wetness, shared by the live shader and the per-hit PT ground: the WATER FILM over the wet ground
#ifndef MT_FILM_RIM
#define MT_FILM_RIM 0.0012   // film8 (?mtfilmrim, mm): rise of the water level at a puddle's edge (4 mm flooded the whole halo: t17)
#endif
#ifndef MT_FILM_CAV
#define MT_FILM_CAV 0.3      // film8 (?mtfilmcav): the wet darkening follows the micro height (0 = the flat multiply of round 7)
#endif
#ifndef MT_FILM_SR
#define MT_FILM_SR 0.9       // film8 (?mtfilmsr): the wet substrate's roughness as a fraction of the dry one (.9 = matte, round 7)
#endif
const float mtHsT[ 40 ] = float[ 40 ]( MT_FILM_HS );   // layer (5) x lod (8): the layer height spread (0..1) NOT resolved at that mip
const float mtSlT[ 5 ] = float[ 5 ]( MT_FILM_SL );     // layer: rms micro slope (tan)
float mtHsAt( int L, float lod ) { float l = clamp( lod, 0.0, 7.0 ); int i = int( l ); return mix( mtHsT[ L * 8 + i ], mtHsT[ L * 8 + min( i + 1, 7 ) ], l - float( i ) ); }
const float mtHmT[ 5 ] = float[ 5 ]( MT_FILM_HM );     // layer: mean of the height channel (0..1)
#ifdef MT_RS
const float mtRlT[ 5 ] = float[ 5 ]( MT_RS, 0.02, MT_RU, MT_RG, MT_RL );   // layer relief (m): soil, moss, silt, gravel, litter
#else
const float mtRlT[ 5 ] = float[ 5 ]( 0.016, 0.02, 0.022, 0.012, 0.01 );
#endif
#ifdef MT_FILM_SD
const float mtSdT[ 5 ] = float[ 5 ]( MT_FILM_SD );     // layer: std of the height channel (0..1)
#else
const float mtSdT[ 5 ] = float[ 5 ]( 0.127, 0.046, 0.123, 0.109, 0.133 );
#endif
// the film depth is counted in units of the layer's OWN height spread (reference: the humus tile, 1.1 mm): a tile with tall elements
// (clods, moss cushions) does not flood between them. mtRf = the layer relief scaled for the film terms
float mtRf( int L ) { return mtRlT[ L ] / clamp( mtSdT[ L ] * mtRlT[ L ] / 0.0011, 0.7, 6.0 ); }
float mtHmAt( int L, float h ) { return ( h - mtHmT[ L ] ) * mtRf( L ); }   // film-scaled metres above (+) / below (-) the layer's own mean surface
// coverage of the film: where the surface lies deeper than the water level below the mean surface (METRES). lvl rises from -5 mm (dry) to
// -MT_FILM_LV (?mtfilmlv, mm) at full rain: crumbly soil / moss hollows get grain-sized films, flat fine layers (grit, silt) none until
// standing water raises the level. hm = blended depth, hsd = the height spread (m) the lookup did not resolve (a far / coarse footprint
// gets the MEAN coverage, never all-or-nothing)
void mtFilmAt( float hm, float wet, float hsd, out float cov, out float lvl ) {
  lvl = mix( - 0.005, - MT_FILM_LV, smoothstep( 0.15, 1.0, wet ) );
  cov = ( 1.0 - smoothstep( lvl - 0.0005 - 1.5 * hsd, lvl + 0.00015 + 1.5 * hsd, hm ) ) * smoothstep( 0.15, 0.4, wet );
}
float mtFilmRough( float cov ) { return mix( 0.08, 0.03, cov * cov ); }   // perceptual: isolated grain-sized films .08, joined water .03
#endif
#ifdef MT_PT_GROUND
#ifdef MT_FILM
float mtPtHm = 0.0, mtPtHsd = 0.0, mtPtMo = 0.0;   // set by mtPtGround for mtPtFilm (same hit): depth about the mean surface / unresolved spread (film-scaled metres), moss weight
#endif
// GROUND step 2 (parity's per-hit PT ground, photomode): the RT layer stack at ONE point. Needs MT_TEX_LOD + MT_TEX_FP; uniforms tGA / tGB / tNoise.
void mtPtGround( vec3 p, vec3 N, vec4 wPre, vec4 aux, float fpM, out vec3 alb, out float rough, out vec2 nTS, out float h, out float ao ) {
  mtFpM = fpM;
  vec2 xz = p.xz;
  float nA = textureLod( tNoise, xz * 0.031, 0.0 ).r, nB = textureLod( tNoise, xz * 0.067 + 0.37, 0.0 ).g, nE = textureLod( tNoise, xz * 0.43 + 0.53, 0.0 ).g;
  vec3 aS, aM, aU, aG, aL = vec3( 0.0 ); float hS, hM, hU, hG, hL = 0.5; vec2 nS, nM, nU, nG, nL = vec2( 0.0 ); float rS, rM, rU, rG, rL = 0.8, oS, oM, oU, oG, oL = 1.0;
  layer( 0.0, xz, TILE_S, 0.83, smoothstep( 0.3, 0.7, nA ), aS, hS, nS, rS, oS );
  layer( 1.0, xz, TILE_M, 2.11, smoothstep( 0.3, 0.7, nB ), aM, hM, nM, rM, oM );
  layer( 2.0, xz, TILE_U, 1.37, smoothstep( 0.35, 0.65, nA ), aU, hU, nU, rU, oU );
  layer( 3.0, xz, TILE_G, 0.51, smoothstep( 0.35, 0.65, nB ), aG, hG, nG, rG, oG );
  float steep = aux.w;
  if ( steep > 0.01 ) {
    vec3 N0 = normalize( N ), T0 = normalize( vec3( 1.0, 0.0, 0.0 ) - N0 * N0.x ), B0 = normalize( vec3( 0.0, 0.0, 1.0 ) - N0 * N0.z );
    sideLayer( 0.0, p, N0, T0, B0, TILE_S, 0.83, smoothstep( 0.3, 0.7, nA ), steep, aS, hS, nS, rS, oS );
    sideLayer( 1.0, p, N0, T0, B0, TILE_M, 2.11, smoothstep( 0.3, 0.7, nB ), steep, aM, hM, nM, rM, oM );
  }
  float wS = wPre.x, wM = wPre.y, wU = wPre.z, wG = wPre.w, wL = aux.x;
#if defined( MT_LAYER ) && defined( MT_TL )
  if ( wL > 0.01 ) layer( 4.0, xz, MT_TL, 1.93, smoothstep( 0.3, 0.7, nE ), aL, hL, nL, rL, oL );
#endif
  // the map block's height blend (MT_HB without the silt hollow-fill term)
  float sS = wS > 0.0 ? wS + hS * 0.5 : -9.0, sM = wM > 0.02 ? wM + hM * 0.65 : -9.0;
#ifdef MT_HB
  float sU = wU > 0.02 ? wU + hU * 0.40 : -9.0, sG = wG > 0.02 ? wG + hG * 0.8 : -9.0, sL = wL > 0.02 ? wL + hL * 0.7 : -9.0;
  float mx = max( max( max( sS, sM ), max( sU, sG ) ), sL ) - 0.14;
#else
  float sU = wU > 0.02 ? wU + hU * 0.40 : -9.0, sG = wG > 0.02 ? wG + hG * 0.45 : -9.0, sL = wL > 0.02 ? wL + hL * 0.5 : -9.0;
  float mx = max( max( max( sS, sM ), max( sU, sG ) ), sL ) - 0.2;
#endif
  float bS = max( sS - mx, 0.0 ), bM = max( sM - mx, 0.0 ), bU = max( sU - mx, 0.0 ), bG = max( sG - mx, 0.0 ), bL = max( sL - mx, 0.0 );
  float bt = bS + bM + bU + bG + bL + 1e-5; bS /= bt; bM /= bt; bU /= bt; bG /= bt; bL /= bt;
#ifdef MT_WET
#ifdef MT_FILM
  rS = rS < 0.6 ? max( rS, 0.55 ) : mix( 0.88, 0.97, smoothstep( 0.6, 0.96, rS ) ) * MT_FILM_SR / 0.9;   // film8: ?mtfilmsr
#else
  rS = rS < 0.6 ? max( rS, 0.55 ) : mix( 0.88, 0.97, smoothstep( 0.6, 0.96, rS ) );
#endif
  rM = mix( 0.85, 0.95, smoothstep( 0.6, 0.9, rM ) );
  rU = mix( 0.75, 0.9, smoothstep( 0.35, 0.7, rU ) );
  rG = mix( 0.6, 0.95, smoothstep( 0.45, 0.85, rG ) );
  rL = mix( 0.65, 0.9, smoothstep( 0.4, 0.8, rL ) );
#endif
  alb = aS * bS + aM * bM + aU * bU + aG * bG + aL * bL;
  rough = rS * bS + rM * bM + rU * bU + rG * bG + rL * bL;
  nTS = nS * bS + nM * bM + nU * bU + nG * bG + nL * bL;
  ao = oS * bS + oM * bM + oU * bU + oG * bG + oL * bL;
#ifdef MT_RS
  h = ( hS - 0.5 ) * MT_RS * bS + ( hU - 0.5 ) * MT_RU * bU + ( hG - 0.5 ) * MT_RG * bG + ( hM - 0.5 ) * 0.02 * bM;
#else
  h = ( hS - 0.5 ) * 0.016 * bS + ( hU - 0.5 ) * 0.022 * bU + ( hG - 0.5 ) * 0.012 * bG + ( hM - 0.5 ) * 0.02 * bM;
#endif
#ifdef MT_RL
  h += ( hL - 0.5 ) * MT_RL * bL;
#endif
#ifdef MT_FILM
  mtPtHm = bS * mtHmAt( 0, hS ) + bM * mtHmAt( 1, hM ) + bU * mtHmAt( 2, hU ) + bG * mtHmAt( 3, hG ) + bL * mtHmAt( 4, hL ); mtPtMo = bM;
  {   // film8c (11-10, parity's site-A page: PT soil beside the puddle .81 x the default's 9 px contrast while RT holds 1.02 x): the live
      // shader darkens the wet ground BY ITS MICRO HEIGHT (round 8, A4); the per-hit albedo is the raw layer colour x the bake's low-frequency
      // ratio, which carries only the MEAN darkening. The same modulation here, about mean 1 (aux.y = the bake's wetness input)
    float mtDp = 0.37 * smoothstep( 0.0, 0.6, aux.y );
    alb *= ( 1.0 - mtDp * clamp( 1.0 - MT_FILM_CAV * clamp( mtPtHm / 0.0011, - 2.0, 2.0 ), 0.35, 1.65 ) ) / ( 1.0 - mtDp );
  }
  {
    float lq = log2( max( fpM, 1e-6 ) * MT_TEXN );
    mtPtHsd = bS * mtHsAt( 0, lq - log2( TILE_S ) ) * mtRf( 0 ) + bM * mtHsAt( 1, lq - log2( TILE_M ) ) * mtRf( 1 ) + bU * mtHsAt( 2, lq - log2( TILE_U ) ) * mtRf( 2 ) + bG * mtHsAt( 3, lq - log2( TILE_G ) ) * mtRf( 3 );
  #ifdef MT_TL
    mtPtHsd += bL * mtHsAt( 4, lq - log2( MT_TL ) ) * mtRf( 4 );
  #endif
  }
#endif
}
float mtPtHeight( vec3 p, vec3 N, vec4 wPre, vec4 aux, float fpM ) {
  vec3 a; float r, h, o; vec2 n;
  mtPtGround( p, N, wPre, aux, fpM, a, r, n, h, o );
  return h;
}
#ifdef MT_FILM
// GROUND V2: the per-hit water film. Call AFTER mtPtGround at the same point. aux.y = the bake's wetness input (I2.y); coatRough is perceptual.
void mtPtFilm( vec4 aux, out float coverage, out float coatRough ) {
  float lvl; mtFilmAt( mtPtHm, aux.y, mtPtHsd, coverage, lvl ); coverage *= ( 1.0 - 0.85 * mtPtMo ) * MT_FILM_K;   // no surface film on moss
  coatRough = mtFilmRough( coverage );
}
// ... with standing water: pud = the puddle mask 0..1 at the hit (the bake's mtBakeH.z). The water level stands 4 mm higher toward the
// puddle (the film joins round it) and the puddle itself is all film - the same rule as the live shader's rim / puddle terms.
void mtPtFilm( vec4 aux, float pud, out float coverage, out float coatRough ) {
  float lvl, c2, rim = smoothstep( 0.05, 0.5, pud );
  mtFilmAt( mtPtHm, aux.y, mtPtHsd, coverage, lvl );
  mtFilmAt( mtPtHm - MT_FILM_RIM * rim * rim, max( aux.y, 0.6 * rim ), mtPtHsd, c2, lvl );   // film8: as the live rim
  coverage = max( max( coverage, c2 * rim ) * ( 1.0 - 0.85 * mtPtMo ), pud ) * MT_FILM_K;   // no surface film on moss; standing water covers it
  coatRough = mtFilmRough( coverage );
}
#endif
#endif
`;
export const MT_GROUND_AT_GLSL = /* glsl */`
// r7 s3 GROUND step 3 (contact's RVT-style junction): the ground material at a world point. Include AFTER MT_LAYER_GLSL
// (ctx.registry.mtGroundAt.glsl carries the whole prefix incl. the uniform declarations). Samplers: tGA + tGB (or tGAB) + tGWT; no tNoise.
#ifdef MT_RS
#define MT_GA_RS MT_RS
#define MT_GA_RU MT_RU
#define MT_GA_RG MT_RG
#else
#define MT_GA_RS 0.016
#define MT_GA_RU 0.022
#define MT_GA_RG 0.012
#endif
#ifdef MT_RL
#define MT_GA_RL MT_RL
#else
#define MT_GA_RL 0.01
#endif
float mtGaL( int i ) { return uGaNz[ i >> 2 ][ i & 3 ]; }
// the terrain's tNoise channel (fq x fq tileable lattice value noise baked to 256 px) rebuilt from its lattice values
float mtGaNz( vec2 uv, int fq, int off ) {
  vec2 p = uv * float( fq ) - float( fq ) / 512.0;   // texel centres: the bake put lattice point k at texel k * 256 / fq
  vec2 i = floor( p ), f = p - i; f = f * f * ( 3.0 - 2.0 * f );
  ivec2 a = ivec2( i ) & ( fq - 1 ), b = ( a + 1 ) & ( fq - 1 );
  return mix( mix( mtGaL( off + a.y * fq + a.x ), mtGaL( off + a.y * fq + b.x ), f.x ), mix( mtGaL( off + b.y * fq + a.x ), mtGaL( off + b.y * fq + b.x ), f.x ), f.y );
}
float mtGaRemap( float L, float r ) {
#ifdef MT_WET
  if ( L < 0.5 ) return r < 0.6 ? max( r, 0.55 ) : mix( 0.88, 0.97, smoothstep( 0.6, 0.96, r ) );
  if ( L < 1.5 ) return mix( 0.85, 0.95, smoothstep( 0.6, 0.9, r ) );
  if ( L < 2.5 ) return mix( 0.75, 0.9, smoothstep( 0.35, 0.7, r ) );
  if ( L < 3.5 ) return mix( 0.6, 0.95, smoothstep( 0.45, 0.85, r ) );
  return mix( 0.65, 0.9, smoothstep( 0.4, 0.8, r ) );
#else
  return r;
#endif
}
// wp: world point; nGeoW: the geometric normal the ground detail is laid on (the terrain normal for an exact match; a stone normal works,
// its y is floored so the frame never degenerates). Out: linear albedo, world normal, roughness, height in metres (mid = 0), AO.
// Planar projection only (the top-down capture has no side-projected banks). Up to 20 array lookups: call it inside the junction band only.
void mtGroundAt( vec3 wp, vec3 nGeoW, out vec3 alb, out vec3 nW, out float rough, out float hL, out float ao ) {
  vec2 xz = wp.xz;
  vec2 uv = clamp( ( xz - uGwtB.xy ) * uGwtB.zw, vec2( 0.002 ), vec2( 0.998 ) );
  vec4 W = texture( tGWT, vec2( uv.x * 0.5, uv.y ) ), Tt = texture( tGWT, vec2( 0.5 + uv.x * 0.5, uv.y ) );
  float wL = clamp( 1.0 - ( W.x + W.y + W.z + W.w ), 0.0, 1.0 );
  float nA = mtGaNz( xz * 0.031, 8, 0 ), nB = mtGaNz( xz * 0.067 + 0.37, 16, 64 );
  alb = vec3( 0.0 ); rough = 0.0; hL = 0.0; ao = 0.0; vec2 nt = vec2( 0.0 ); float ws = 1e-4;
  vec3 a; float h, r, o; vec2 n;
  if ( W.x > 0.01 ) { layer( 0.0, xz, TILE_S, 0.83, smoothstep( 0.3, 0.7, nA ), a, h, n, r, o ); alb += a * W.x; rough += mtGaRemap( 0.0, r ) * W.x; nt += n * W.x; hL += ( h - 0.5 ) * MT_GA_RS * W.x; ao += o * W.x; ws += W.x; }
  if ( W.y > 0.01 ) { layer( 1.0, xz, TILE_M, 2.11, smoothstep( 0.3, 0.7, nB ), a, h, n, r, o ); alb += a * W.y; rough += mtGaRemap( 1.0, r ) * W.y; nt += n * W.y; hL += ( h - 0.5 ) * 0.02 * W.y; ao += o * W.y; ws += W.y; }
  if ( W.z > 0.01 ) { layer( 2.0, xz, TILE_U, 1.37, smoothstep( 0.35, 0.65, nA ), a, h, n, r, o ); alb += a * W.z; rough += mtGaRemap( 2.0, r ) * W.z; nt += n * W.z; hL += ( h - 0.5 ) * MT_GA_RU * W.z; ao += o * W.z; ws += W.z; }
  if ( W.w > 0.01 ) { layer( 3.0, xz, TILE_G, 0.51, smoothstep( 0.35, 0.65, nB ), a, h, n, r, o ); alb += a * W.w; rough += mtGaRemap( 3.0, r ) * W.w; nt += n * W.w; hL += ( h - 0.5 ) * MT_GA_RG * W.w; ao += o * W.w; ws += W.w; }
#ifdef MT_TL
  if ( wL > 0.01 ) { layer( 4.0, xz, MT_TL, 1.93, smoothstep( 0.3, 0.7, mtGaNz( xz * 0.43 + 0.53, 16, 64 ) ), a, h, n, r, o ); alb += a * wL; rough += mtGaRemap( 4.0, r ) * wL; nt += n * wL; hL += ( h - 0.5 ) * MT_GA_RL * wL; ao += o * wL; ws += wL; }
#endif
  alb /= ws; rough /= ws; nt /= ws; hL /= ws; ao /= ws;
  alb *= exp2( ( Tt.rgb - 0.5 ) * 8.0 );               // the terrain's low-frequency logic (wet, tints, bank, margin ...) as final / raw
  rough = clamp( rough + ( Tt.a - 0.5 ) * 2.0, 0.04, 1.0 );   // the capture's own offset: .5 + .5 ( final - raw )
  vec3 Ng = normalize( vec3( nGeoW.x, max( nGeoW.y, 0.35 ), nGeoW.z ) );
  vec3 gT = normalize( vec3( 1.0, 0.0, 0.0 ) - Ng * Ng.x ), gB = normalize( vec3( 0.0, 0.0, 1.0 ) - Ng * Ng.z );
  nW = normalize( gT * nt.x + gB * nt.y + Ng * sqrt( max( 0.0, 1.0 - dot( nt, nt ) ) ) );   // the terrain's own tangent frame
}
`;
// >>> MT_MESO
// r7 s3 GROUND V3: MESO relief of the garden ground (5-50 cm wavelength, 1-4 cm): gentle lumps, clods, trodden dishes, rills down the
// fall line, drip pits under the eaves; flattened into the puddle basins. Integer hashes only, no samplers (a JS twin can reproduce it).
// mtMesoHG returns ( height m, dh/dx, dh/dz ). drv = ( clods 0..1, trodden 0..1, rills 0..1, puddle floor 0..1 ),
// drv2 = ( gate 0..1: 0 at paving / contact feet / under water, drip pits 0..1, downhill direction xz (unit, or 0 on the flat) ),
// rim = the collar just outside standing water 0..1 (never below the coarse ground there, +4 mm).
export const MT_MESO_GLSL = /* glsl */`
float mtMsH( ivec2 i, int s ) {
  uvec2 q = uvec2( i + 32768 );
  uint h = ( q.x * 0x8da6b343u ) ^ ( q.y * 0xd8163841u ) ^ ( uint( s ) * 0xcb1ab31fu );
  h ^= h >> 16; h *= 0x7feb352du; h ^= h >> 15; h *= 0x846ca68bu; h ^= h >> 16;
  return float( h >> 8 ) * ( 1.0 / 16777216.0 );
}
vec3 mtMsVN( vec2 p, int s ) {   // value noise 0..1 and its gradient (quintic)
  vec2 i = floor( p ), f = p - i; ivec2 c = ivec2( i );
  vec2 u = f * f * f * ( f * ( f * 6.0 - 15.0 ) + 10.0 ), du = 30.0 * f * f * ( f * ( f - 2.0 ) + 1.0 );
  float a = mtMsH( c, s ), b = mtMsH( c + ivec2( 1, 0 ), s ), d = mtMsH( c + ivec2( 0, 1 ), s ), e = mtMsH( c + ivec2( 1, 1 ), s );
  float k1 = b - a, k2 = d - a, k3 = a - b - d + e;
  return vec3( a + k1 * u.x + k2 * u.y + k3 * u.x * u.y, du.x * ( k1 + k3 * u.y ), du.y * ( k2 + k3 * u.x ) );
}
vec3 mtMsBump( vec2 p, int s ) {   // lumps, one per cell: elliptical, flat-topped, a crease at the foot; the highest wins: ( 0..1, gradient )
  vec2 i = floor( p ), f = p - i; ivec2 c = ivec2( i ); vec3 o = vec3( 0.0 );
  for ( int y = -1; y <= 1; y ++ ) for ( int x = -1; x <= 1; x ++ ) {
    ivec2 n = c + ivec2( x, y );
    vec2 d = f - ( vec2( float( x ), float( y ) ) + vec2( mtMsH( n, s ), mtMsH( n, s + 1 ) ) * 0.8 + 0.1 );
    float a = mtMsH( n, s + 4 ) * 6.2832, e = mix( 0.6, 1.0, mtMsH( n, s + 5 ) ), ca = cos( a ), sa = sin( a );
    vec2 d2 = vec2( ca * d.x + sa * d.y, ( ca * d.y - sa * d.x ) / e );
    float r2 = mix( 0.42, 0.78, mtMsH( n, s + 2 ) ); r2 *= r2;
    float q = 1.0 - dot( d2, d2 ) / r2;
    if ( q > 0.0 ) {
      float k = mix( 0.35, 1.0, mtMsH( n, s + 3 ) ), v = k * q * ( 2.0 - q );
      if ( v > o.x ) o = vec3( v, vec2( ca * d2.x - sa * d2.y / e, sa * d2.x + ca * d2.y / e ) * ( - 4.0 * k * ( 1.0 - q ) / r2 ) );
    }
  }
  return o;
}
vec3 mtMsRill( vec2 xz, vec2 dir ) {   // meandering U-shaped channels along dir, one per 22 cm lane, fading in and out: ( depth 0..1, gradient )
  vec2 pr = vec2( - dir.y, dir.x );
  float u = dot( xz, pr ) / 0.22, v = dot( xz, dir ), c0 = floor( u ); vec3 o = vec3( 0.0 );
  for ( int k = -1; k <= 1; k ++ ) {
    float c = c0 + float( k ); ivec2 ci = ivec2( int( c ), 7 );
    vec3 m = mtMsVN( vec2( v / 0.8, c * 1.37 ), 62 ), st = mtMsVN( vec2( v / 1.6 + 3.1, c * 2.11 ), 63 );
    float w = mix( 0.16, 0.26, mtMsH( ci, 64 ) );                                              // half width, lane units (3.5-5.7 cm)
    float d = ( u - ( c + 0.5 + ( mtMsH( ci, 61 ) - 0.5 ) * 0.5 + ( m.x - 0.5 ) * 0.9 ) ) / w, q = 1.0 - d * d;
    if ( q > 0.0 ) {
      float t = clamp( ( st.x - 0.35 ) / 0.25, 0.0, 1.0 ), sv = t * t * ( 3.0 - 2.0 * t ), dep = sv * q * q * q;
      if ( dep > o.x ) {
        float gu = sv * 3.0 * q * q * ( - 2.0 * d / w );                                       // d dep / d u (lane units)
        o = vec3( dep, gu / 0.22, - gu * 0.9 * m.y / 0.8 + q * q * q * 6.0 * t * ( 1.0 - t ) / 0.25 * st.y / 1.6 );   // ( dep, across /m, along /m )
      }
    }
  }
  return vec3( o.x, pr * o.y + dir * o.z );
}
// root ridges round ONE trunk: p = xz - trunk centre, r0 = trunk radius at the ground, k ridges that start where k * atan( p.y, p.x ) + ph = 2 pi j
// (the trunk's buttress lobes), amp = height (m), reach = length beyond r0 (m), seed = integer per tree. Every ridge has its own length,
// height and drift (integer hash of ridge index and seed); the two nearest are evaluated, the higher wins. ( h, gradient )
vec3 mtMsRoots( vec2 p, float r0, float k, float ph, float amp, float reach, float seed ) {
  float d = length( p );
  if ( d < 1e-3 || d > r0 + 1.1 * reach ) return vec3( 0.0 );
  float th = atan( p.y, p.x ), sp = 6.2831853 / k, j0 = floor( ( k * th + ph ) / 6.2831853 );
  vec3 o = vec3( 0.0 ); vec2 er = p / d;
  for ( int c = 0; c < 2; c ++ ) {
    float j = j0 + float( c ); ivec2 id = ivec2( int( mod( j, k ) ), int( seed ) );
    float rc = reach * mix( 0.55, 1.1, mtMsH( id, 72 ) ), am = amp * mix( 0.6, 1.1, mtMsH( id, 73 ) );
    float ds = d > r0 ? 1.0 / rc : 0.0, s = clamp( ( d - r0 ) / rc, 0.0, 1.0 );
    if ( s >= 1.0 ) continue;
    vec3 wg = mtMsVN( vec2( d * 2.5 + seed * 0.37, float( id.x ) * 1.7 + 0.5 ), 71 );
    float dr = 1.6 * ( wg.x - 0.5 ) / k + ( mtMsH( id, 74 ) - 0.5 ) * 0.5 * sp;                 // drift from the lobe (rad), x s
    float a = th - ( 6.2831853 * j - ph ) / k - dr * s, da = - ( 1.6 * wg.y * 2.5 / k * s + dr * ds );
    a = mod( a + 3.14159265, 6.2831853 ) - 3.14159265;
    float f = ( 1.0 - s ) * ( 1.0 - s ), df = - 2.0 * ( 1.0 - s ) * ds;
    float wr = mix( 0.55 * r0, 0.03, s ), dwr = ( 0.03 - 0.55 * r0 ) * ds;                      // half width (m)
    float lat = a * d, q = 1.0 - lat * lat / ( wr * wr );
    if ( q <= 0.0 ) continue;
    float g = q * q * q, gl = - 6.0 * q * q * lat / ( wr * wr ), gw = 6.0 * q * q * lat * lat / ( wr * wr * wr ), h = am * f * g;
    if ( h > o.x ) o = vec3( h, er * ( am * ( df * g + f * ( gl * ( a + d * da ) + gw * dwr ) ) ) + vec2( - er.y, er.x ) * ( am * f * gl ) );
  }
  return o;
}
float mtMsCol = 0.004;   // the collar's height above the coarse ground (m); ?mtpudwarp=2 lowers it (soft bank)
vec3 mtMesoHG( vec2 xz, vec4 drv, vec4 drv2, float rim ) {
  vec3 n0 = mtMsVN( xz / 0.45, 11 );
  vec3 o = 0.012 * vec3( n0.x - 0.5, n0.yz / 0.45 );                                   // gentle lumps, +-6 mm
  if ( drv.x > 0.01 ) {                                                                 // clods: 24 cm (16 mm) + 10 cm (7 mm)
    vec3 b1 = mtMsBump( xz / 0.24, 21 ), b2 = mtMsBump( xz / 0.10 + 3.7, 31 );
    o += drv.x * ( 0.016 * vec3( b1.x - 0.3, b1.yz / 0.24 ) + 0.007 * vec3( b2.x - 0.3, b2.yz / 0.10 ) );
  }
  if ( drv.y > 0.01 ) {                                                                 // trodden: compacted (flatter) dishes, 5-12 mm down
    vec3 t = mtMsVN( xz / 0.35 + 7.3, 41 );
    o = mix( o, 0.35 * o, drv.y ) - drv.y * 0.012 * vec3( 0.4 + 0.6 * t.x, 0.6 * t.yz / 0.35 );
  }
  if ( drv.z > 0.01 ) o -= drv.z * 0.016 * mtMsRill( xz, drv2.zw );                     // rills, up to 16 mm
  if ( drv2.y > 0.01 ) { vec3 p = mtMsBump( xz / 0.08 + 1.9, 51 ); o -= drv2.y * 0.007 * vec3( p.x, p.yz / 0.08 ); }   // drip pits, 8 cm, 7 mm
  o *= drv2.x;
  o = mix( o, vec3( - 0.006, 0.0, 0.0 ), drv.w );                                       // puddle floor: flat, silted, 6 mm down
  return vec3( mix( o.x, max( o.x, 0.0 ) + mtMsCol, rim ), o.yz * ( 1.0 - rim * ( 1.0 - step( 0.0, o.x ) ) ) );   // its collar: at or above the coarse ground, +4 mm
}
float mtMesoHeight( vec2 xz, vec4 drv, vec4 drv2, float rim ) { return mtMesoHG( xz, drv, drv2, rim ).x; }
`;
// <<< MT_MESO
const FRAG_PARS = /* glsl */`
varying vec4 vMaskA;
varying float vLow;
varying vec3 vTW;
varying vec3 vNW;
#ifdef MT_GAB
uniform highp sampler2DArray tGAB;   // GROUND step 2 (?pmgroundpt): one ground array, B at + MT_GBO
#else
uniform highp sampler2DArray tGA, tGB;
#endif
uniform sampler2D tMargin;
uniform vec4 uMarginB;
uniform sampler2D tNoise;
uniform float uWaterY, uTime, uRain;
uniform vec3 uHill;
uniform vec3 uFogColor;
uniform sampler2D uGroundReflMap;
uniform mat4 uGroundReflMatrix;
uniform float uGroundReflY, uGroundReflValid;
__OCC__
${MT_LAYER_GLSL}#ifdef MT_BAKE_WT
vec4 mtBakeW = vec4( 0.0 ), mtBakeT = vec4( 0.5 ), mtBakeI1 = vec4( 0.0 ), mtBakeI2 = vec4( 0.0 );   // GROUND step 2 bake masks (parity's pass tail writes gl_FragColor = mtBakeW / mtBakeT)
#endif
#ifdef MT_FILM
float mtFilmCov = 0.0, mtFilmR = 0.06, mtFilmSky = 1.0, mtSubF0 = 0.04, mtSubSpec = 1.0; vec3 mtFilmN = vec3( 0.0, 1.0, 0.0 );   // GROUND V2: the water film (coat lobe; a PT bake tail may read these) + the substrate specular
#endif
#ifdef MT_BAKE_RO
float mtBakeRo = 0.5;   // GROUND step 3 capture: .5 + .5 ( final roughness - the raw layer blend ), +-1 range (under water / puddles exceed mtBakeT.a's +-.5)
#endif
#if defined( MT_MESO ) || defined( MT_BAKE_H )
${MT_MESO_GLSL}
#define MT_TREE_N 64
uniform vec4 uMtTrees[ MT_TREE_N ], uMtTreesB[ MT_TREE_N ]; uniform int uMtTreeN;   // trunks: ( x, z, radius at the ground, lobes ), ( world phase, ridge height, reach, seed )
#endif
#ifdef MT_BAKE_H
vec4 mtBakeH = vec4( 0.0, 0.0, 0.0, 1.0 );   // GROUND V3 (parity's one-texel-per-vertex pass writes it): ( micro relief m, meso relief m, standing water 0..1, 1 )
#endif
vec3 tgH3( vec2 id, float s ) { return fract( sin( vec3( dot( id, vec2( 127.1, 311.7 ) ), dot( id, vec2( 269.5, 183.3 ) ), dot( id, vec2( 419.2, 371.9 ) ) ) + s ) * 43758.5453 ); }
vec2 tgRing( vec2 p, float t, float dens, float seed ) {
  vec2 id = floor( p ); vec2 f = fract( p ) - 0.5;
  vec3 h = tgH3( id, seed );
  float tt = t * ( 0.75 + 0.5 * h.z ) + h.x * 9.0;
  float ph = fract( tt );
  vec3 h2 = tgH3( vec2( floor( tt ), h.y * 113.0 ), seed + 1.7 );
  if ( h2.x > dens ) return vec2( 0.0 );
  vec2 d = f - ( h2.yz - 0.5 ) * 0.36;
  float r = length( d );
  float x = ( r - ph * 0.46 ) * 22.0;
  float env = ( 1.0 - ph ); env *= env * smoothstep( 0.5, 0.3, r );
  return d / max( r, 1e-4 ) * ( - sin( clamp( x, - 3.14159, 3.14159 ) ) * exp( - x * x * 0.35 ) * env );
}
vec2 tgRipples( vec2 xz, float t, float dens ) { return tgRing( xz * 4.3, t, dens, 0.0 ) + tgRing( xz * 5.7 + 0.37, t * 1.09, dens, 3.1 ); }
#ifdef MT_CTPOCKET
// r7 s3 matint pocket v4: moss COLONY mask - integer-hash value noise, the same numbers as plants/ground.js pkColony(), so the flat
// terrain colonies (any distance, PT bake) and the 3-D cushion lobes of the near LOD tiles share one layout
float mtPkHash( ivec2 c, uint s ) {
  uint h = ( uint( c.x + 4096 ) * 0x8da6b343u ) ^ ( uint( c.y + 4096 ) * 0xd8163841u ) ^ s;
  h ^= h >> 16; h *= 0x7feb352du; h ^= h >> 15; h *= 0x846ca68bu; h ^= h >> 16;
  return float( h >> 8 ) * ( 1.0 / 16777216.0 );
}
float mtPkVN( vec2 p, uint s ) {
  vec2 i = floor( p ), f = p - i; f = f * f * ( 3.0 - 2.0 * f );
  ivec2 c = ivec2( i );
  float a = mtPkHash( c, s ), b = mtPkHash( c + ivec2( 1, 0 ), s ), d = mtPkHash( c + ivec2( 0, 1 ), s ), e = mtPkHash( c + ivec2( 1, 1 ), s );
  return mix( mix( a, b, f.x ), mix( d, e, f.x ), f.y ) * 2.0 - 1.0;
}
float mtPkColony( vec2 xz ) { return 0.68 * mtPkVN( xz * 5.5, 17u ) + 0.32 * mtPkVN( xz * 14.0, 29u ); }
#endif
`;
const FRAG_MAP = /* glsl */`
vec3 tAlb; float tRough; vec3 tNW; float tAO; float tPud = 0.0; float tFloor = 0.0; float tFogMix = 0.0; vec2 tRip = vec2( 0.0 );
#ifdef PM_BAKE_PUD_FLOOR
float pmPudSpec = 1.0;   // specular intensity of this ground texel for the tracer (photomode/bake.js writes it to the ORM tile's alpha on planes-on builds): 1 = as today, MT_PUDFLOOR_SP under a puddle plane
#endif
{
  vec2 xz = vTW.xz;
#if defined( MT_PTLOD ) && defined( PM_BAKE ) && !defined( PM_BAKE_FP )
  // ?mtptlod in a VIEW tile (rendered from the picture camera, bake.js: texel ~ 1/1.6 picture pixel, no footprint defines): bias log2(1.6)
  mtLodB = 0.678 * MT_PTLOD_K;
#endif
#if defined( MT_PTLOD ) && defined( PM_BAKE ) && defined( PM_BAKE_FP ) && defined( PM_BAKE_C0 ) && defined( PM_BAKE_PXA )
  {   // ?mtptlod (PT bake only, top-down tiles): footprint of the picture's pixel at this texel vs the bake texel -> texture LOD bias
    float mtAD = distance( vTW, PM_BAKE_C0 );
  #ifdef PM_BAKE_C1
    mtAD = min( mtAD, distance( vTW, PM_BAKE_C1 ) );
  #endif
  #ifdef PM_BAKE_C2
    mtAD = min( mtAD, distance( vTW, PM_BAKE_C2 ) );
  #endif
    float mtFB = max( max( fwidth( vTW.x ), fwidth( vTW.z ) ), 1e-5 );
    mtLodB = clamp( log2( max( mtAD * PM_BAKE_PXA, 1e-5 ) / mtFB ) * MT_PTLOD_K, 0.0, 4.0 );
  }
#endif
  float nA = texture2D( tNoise, xz * 0.031 ).r;
  float nB = texture2D( tNoise, xz * 0.067 + 0.37 ).g;
  float nC = texture2D( tNoise, xz * 0.19 + 0.11 ).b;
  float nD = texture2D( tNoise, xz * 0.021 + 0.71 ).a;
  float nE = texture2D( tNoise, xz * 0.43 + 0.53 ).g;
#ifdef MT_PUDWARP
  // ORGANIC PUDDLE OUTLINE (?mtpudwarp): puddle, basin and litter hollow are cut from the per-vertex hollow measure on the 16 cm mesh,
  // whose contours are polylines (as displaced geometry: a polygon bank). Two octaves of noise at ~20 cm and ~7 cm, +- 1.1 / 0.5 mm
  // of hollow depth, bend those segments; mean 0, so the water area stays
  float mtPw = ( ( texture2D( tNoise, xz * 1.31 + 0.17 ).b - 0.5 ) * 0.0022 + ( texture2D( tNoise, xz * 3.7 + 0.61 ).a - 0.5 ) * 0.0010 ) * MT_PUDWARP_K;
#endif
  float shore = vMaskA.x, pave = vMaskA.y, damp = vMaskA.z, outer = vMaskA.w;
  vec3 N0 = normalize( vNW );
  float slope = 1.0 - N0.y;
  float flatness = smoothstep( 0.90, 0.985, N0.y );
  vec2 dOv = max( abs( xz ) - vec2( 28.5, 22.5 ), 0.0 );
  float dOut = length( dOv );

  vec3 aS, aM, aU, aG; float hS, hM, hU, hG; vec2 nS, nM, nU, nG; float rS, rM, rU, rG, oS, oM, oU, oG;
  layer( 0.0, xz, TILE_S, 0.83, smoothstep( 0.3, 0.7, nA ), aS, hS, nS, rS, oS );
  layer( 1.0, xz, TILE_M, 2.11, smoothstep( 0.3, 0.7, nB ), aM, hM, nM, rM, oM );
  layer( 2.0, xz, TILE_U, 1.37, smoothstep( 0.35, 0.65, nA ), aU, hU, nU, rU, oU );
  layer( 3.0, xz, TILE_G, 0.51, smoothstep( 0.35, 0.65, nB ), aG, hG, nG, rG, oG );
  float steep = smoothstep( 0.1, 0.32, slope );
#ifdef MT_CTPOCKET
  // v4c: pocket weight dilated ~12 cm - ground under an overhang that contact's map counts as inside the stone (w = 0) is pocket too
  float mtPkD = contactPocket( xz ).x;
  mtPkD = max( mtPkD, 0.85 * max( max( contactPocket( xz + vec2( 0.12, 0.0 ) ).x, contactPocket( xz - vec2( 0.12, 0.0 ) ).x ),
                                  max( contactPocket( xz + vec2( 0.0, 0.12 ) ).x, contactPocket( xz - vec2( 0.0, 0.12 ) ).x ) ) );
  steep = max( steep, smoothstep( 0.04, 0.16, slope ) * mtPkD );   // pockets: full side projection (no planar soil streaks)
#endif
  if ( steep > 0.01 ) {
    vec3 T0 = normalize( vec3( 1.0, 0.0, 0.0 ) - N0 * N0.x ), B0 = normalize( vec3( 0.0, 0.0, 1.0 ) - N0 * N0.z );
    sideLayer( 0.0, vTW, N0, T0, B0, TILE_S, 0.83, smoothstep( 0.3, 0.7, nA ), steep, aS, hS, nS, rS, oS );
    sideLayer( 1.0, vTW, N0, T0, B0, TILE_M, 2.11, smoothstep( 0.3, 0.7, nB ), steep, aM, hM, nM, rM, oM );
  }
#ifdef MT_BAKE_WT
  vec3 mtA0S = aS, mtA0M = aM, mtA0U = aU, mtA0G = aG;   // raw layer texels (T bake: the per-hit raw blend's twin)
#endif

  float under = smoothstep( uWaterY + 0.04, uWaterY - 0.10, vTW.y );
  // bank band: wet mud / silt / pebbles from the waterline up the bank face (height above water, so it follows
  // the irregular shoreline), its upper edge broken into the moss by two noise scales
  float bankH = vTW.y - uWaterY;
  float bankMud = ( 1.0 - under ) * max( 1.0 - smoothstep( -0.05, 0.14 + 0.5 * nB * nB, shore ),
      ( 1.0 - smoothstep( 0.1 + 0.12 * nE, 0.26 + 0.2 * nC + 0.12 * nE, bankH ) ) * ( 1.0 - smoothstep( 0.8, 1.6, shore ) ) );
  // r3b paving margin (tMargin.r = metres to the nearest BUILT paving stone / 0.6) and trodden soil (b): the strip
  // beside the stones stays wetter (run-off), carries grit / silt washed off the paving and splashed soil; moss
  // starts a few irregular cm out. Trodden ground (cut junction corners, stepping-stone bands, the stone table) is
  // bare, compacted and smoother, and sits in shallow hollows that hold the rain.
  vec4 mgT = texture2D( tMargin, ( xz - uMarginB.xy ) * uMarginB.zw );
  float dPv = mgT.r * 0.6;
  float marg = ( 1.0 - smoothstep( 0.012, 0.045 + 0.17 * nE * ( 0.5 + 0.8 * nC ), dPv ) ) * ( 1.0 - under ) * ( 1.0 - outer );
  marg *= 1.0 - smoothstep( 0.06, 0.16, slope );   // flat ground only (planar layers smear on the step cuts)
  float trod = mgT.b * ( 1.0 - under ) * ( 1.0 - outer );
  // moss: damp & shaded ground (wall feet, under trees), along and between paving, the moist band above the
  // shore, scattered drifts; thin on slopes, almost none in the outer lanes. Fibrous edges come from the moss
  // cushion height in the height blend (wide transition), not from a hard noise threshold.
  float hill = smoothstep( 0.25, 1.1, vTW.y ) * ( 1.0 - outer );
  float paveEdge = clamp( pave * ( 1.0 - pave ) * 4.0, 0.0, 1.0 );
  float mossy = damp * 0.72 + pave * 0.3 + paveEdge * 0.22
              + smoothstep( 0.45, 0.85, nA * 0.5 + nD * 0.3 + nB * 0.2 ) * 0.5
              - smoothstep( 0.45, 0.75, nE * 0.6 + nC * 0.4 ) * 0.35
              + smoothstep( 2.8, 0.9, shore ) * smoothstep( 0.2, 0.6, shore ) * 0.4
              - smoothstep( 0.12, 0.38, slope ) * 0.42 * ( 1.0 - hill * 0.55 )
              + hill * 0.34 * smoothstep( 0.3, 0.7, nB * 0.5 + nC * 0.3 + nE * 0.2 );   // 土石相间: moss cushions over the hill
  mossy = clamp( mossy, 0.0, 1.0 ) * ( 1.0 - under ) * ( 1.0 - outer * 0.85 ) * ( 1.0 - bankMud * 0.8 );
  mossy *= ( 1.0 - 0.7 * marg ) * ( 1.0 - 0.9 * trod );
  // r5 (detail#14 / art#22): break the uniform 'golf green': bare compacted damp soil patches (0.4-1.5 m, irregular),
  // thin moss with the soil showing through, and a species / vigour mosaic of the moss itself (below)
  float nF = texture2D( tNoise, xz * 0.83 + 0.21 ).r, nG2 = texture2D( tNoise, xz * 2.3 + 0.67 ).a, nH = texture2D( tNoise, xz * 0.11 + 0.43 ).g;
  float bare = smoothstep( 0.62, 0.8, nF * 0.55 + nH * 0.3 + nC * 0.15 + ( nE - 0.5 ) * 0.18 ) * ( 1.0 - hill * 0.4 ) * ( 1.0 - damp * 0.45 ) * ( 1.0 - outer );
  float thin = smoothstep( 0.4, 0.68, nG2 * 0.65 + nC * 0.35 ) * ( 1.0 - damp * 0.5 );
  mossy *= ( 1.0 - 0.88 * bare ) * ( 1.0 - 0.4 * thin );
  // 土石相间: grit and slope-wash gravel on the hill flanks
  float stony = hill * smoothstep( 0.06, 0.28, slope ) * smoothstep( 0.38, 0.78, nB * 0.55 + nE * 0.45 );
  float grav = outer * pave * smoothstep( 0.35, 0.65, nB * 0.6 + nC * 0.4 ) * 0.75;
  float wS = 0.55 * ( 1.0 - under );
  float wM = mossy * 1.05;
  float wU = max( under, bankMud );
  // pebble beach patches on the lower bank (gravel layer)
  float beach = bankMud * smoothstep( 0.42, 0.68, nC * 0.55 + nE * 0.45 ) * ( 1.0 - smoothstep( 0.18, 0.36, bankH ) );
  float wG = max( grav, beach * 0.95 ) * ( 1.0 - under );
  // silt and a little dark grit washed off the stones (patchy, never a pale pebble border)
  wU = max( wU, marg * smoothstep( 0.3, 0.6, nC * 0.5 + nE * 0.5 ) * 0.75 );
  wG = max( wG, marg * smoothstep( 0.62, 0.82, nE * 0.6 + nB * 0.4 ) * 0.5 );
#ifdef MT_LAYER
  // r7 s3 matint LAYER LOGIC (client reference photos 地表/: a trodden band with a stepped transition, height blend, water only
  // in hollows, leaves gathered by wind / water, one colour family). Live + PT bake (the tracer bakes this shader).
  float mtFlat = 1.0 - smoothstep( 0.06, 0.16, slope );
  float mtOpen = ( 1.0 - under ) * ( 1.0 - outer );
  // real hollows (the vertex sits below its ~0.45 m surroundings), same measure as the puddles below
  float mtHolD = vLow + ( nE - 0.5 ) * 0.004 + ( nB - 0.5 ) * 0.003;
#ifdef MT_PUDWARP
  mtHolD += mtPw;
#endif
  float mtHol = smoothstep( 0.0022, 0.0062, mtHolD ) * mtOpen * mtFlat;
  float mtSh = 0.0, mtCore = 0.0;
  #ifdef MT_TROD
  // 碾压带: the trodden core (stepping-stone bands, junction corners) is compacted path soil = the gravel layer pressed flat; its
  // edge and the strip beside the built paving collect the stones pushed aside (coarser: the gravel tile sampled 1.6x larger),
  // then fines / sand, then the moss starts (阶梯式过渡: big stones -> small -> fines -> moss)
  mtCore = smoothstep( 0.5, 0.9, trod );
  float mtTrSh = smoothstep( 0.08, 0.42, trod ) * ( 1.0 - mtCore );
  float mtPvSh = smoothstep( 0.004, 0.03, dPv ) * ( 1.0 - smoothstep( 0.05 + 0.07 * nE, 0.13 + 0.1 * nC, dPv ) ) * mtFlat;
  mtSh = max( mtTrSh, mtPvSh * 0.85 ) * ( 0.35 + 0.65 * smoothstep( 0.3, 0.7, nB * 0.6 + nE * 0.4 ) ) * mtOpen;
  // look 2: the shoulder is the pushed-aside STONES poking out of the soil / moss (gravel weight gated by the coarse gravel height),
  // not a gravel carpet (look 1 drew a pale continuous ring round every stepping stone)
  float mtShW = 0.0;
  if ( mtSh > 0.01 ) {
    vec3 aG2; float hG2, rG2, oG2; vec2 nG2;
    layer( 3.0, xz, TILE_G * 1.6, 2.37, smoothstep( 0.35, 0.65, nC ), aG2, hG2, nG2, rG2, oG2 );
    float big = mtSh * ( 1.0 - smoothstep( 0.08, 0.16, dPv ) * ( 1.0 - mtTrSh ) );
    aG = mix( aG, aG2, big ); hG = mix( hG, hG2, big ); nG = mix( nG, nG2, big ); rG = mix( rG, rG2, big ); oG = mix( oG, oG2, big );
    mtShW = mtSh * ( 0.2 + 0.8 * smoothstep( 0.4, 0.75, hG ) );
  }
  wG = max( wG, max( mtShW * 0.9, mtCore * 0.7 * mtOpen ) );
  wM *= 1.0 - 0.6 * max( mtSh, mtCore );
  #endif
  #ifdef MT_CONTACT
  // r7 s3 contact hook (M5, ?mtcontact=1, default off): where a rock / trunk / plinth / step enters the soil (contact field of
  // src/modules/contact/field.js, its reference weights; uCtOn = 0 -> no contact anywhere), physical order outward: damp band,
  // humus heap (wider uphill), grit ring / downslope fan, moss ring (never on the heap), leaf trap (uphill), drip-line grit strip
  vec4 ctW; vec2 ctL;
  contactGround( xz, nB, nC, nE, ctW, ctL );
  ctW *= mtOpen; ctL *= mtOpen;
  wS = max( wS, ctW.y * 0.9 );
  wM *= 1.0 - 0.85 * ctW.y;
  wG = max( wG, max( ctW.z * 0.8, ctL.y * 0.75 ) );
  wM = max( wM, ctW.w * 0.9 );
  #ifdef MT_CTPOCKET
  // STEEP POCKETS between stacked stones (client 'hill' box 1; planner 11-05, joint with r7_s3_contact, contact's pocket map): the
  // moss there is the CARPET's separate 3-D cushions (plants/ground.js scatters them on the same map, its shells are taken out);
  // the ground under / between them is dark damp humus with fibres and roots - no terrain moss sheet (contactGround's own cushion
  // weights would not line up with the carpet's), no grit / silt, never a glossy film (the rain runs off the faces)
  float mtPk = mtPkD * mtOpen;
  vec2 mtPc = xz;
  if ( mtPk > 0.01 ) {
    vec2 pw = pow( abs( N0.xz ) + 1e-3, vec2( 8.0 ) ); pw /= ( pw.x + pw.y );
    mtPc = steep > 0.5 ? ( pw.x > pw.y ? vTW.zy : vTW.xy ) : xz;   // side-projected on the faces (no smear down the fall line)
    wM *= 1.0 - 0.85 * mtPk;
    wS = mix( wS, 0.85, mtPk );
    aS *= 1.0 - 0.06 * mtPk;   // contactGround's damp band already darkens the pocket (x.75); v5 .32 -> .06 (with the rain the faces crushed to ~.02 = a flat dark skin)
    wG *= 1.0 - mtPk; wU *= 1.0 - 0.8 * mtPk;
    // v4 (planner budget): the colonies themselves, flat (moss layer + its normal stack) - the same mask / terms as the cushion builder
    float mtTanS = length( N0.xz ) / max( N0.y, 0.05 );
    float mtCm = mtPkColony( xz ) + 0.1 + 0.12 * ( smoothstep( 0.3, 0.8, mtPk ) - 0.5 ) - 0.48 * smoothstep( 1.4, 2.6, mtTanS ) - 0.6 * contactPocket( xz ).y;
    // v5: a finer third octave (terrain only) breaks the flat colonies into smaller clumps; soft edge set INSIDE the 3-D lobes' edge (m = 0)
    float mtCmT = mtCm + 0.22 * mtPkVN( xz * 33.0, 41u );
    wM = max( wM, 1.1 * smoothstep( 0.25, 0.4, mtPk ) * smoothstep( 0.02, 0.22, mtCmT ) );
  }
  #endif
  #endif
  #ifdef MT_HB
  // mud and water fill the hollows: the silt layer at a constant fill level, so soil crumbs / stones above it poke through
  float mtFill = mtHol * 0.9;
  wU = max( wU, mtFill );
  #else
  float mtFill = 0.0;
  #endif
  // leaves: piled against the stone edges (wind), along the puddle rims (water) and a few sunk in them; drift patches
  float wL = 0.0;
  vec3 aL = vec3( 0.0 ); float hL = 0.0, rL = 0.8, oL = 1.0; vec2 nL = vec2( 0.0 );
  #ifdef MT_LEAF
  {
    float drift = smoothstep( 0.42, 0.7, nD * 0.55 + nC * 0.25 + nA * 0.2 );
    float edge = ( 1.0 - smoothstep( 0.03 + 0.05 * nE, 0.09 + 0.08 * nC, dPv ) ) * mtFlat;
    float rim = smoothstep( 0.0012, 0.0035, mtHolD ) * ( 1.0 - smoothstep( 0.0052, 0.0075, mtHolD ) );
    float sunk = smoothstep( 0.006, 0.009, mtHolD ) * smoothstep( 0.62, 0.8, nE * 0.6 + nB * 0.4 );
    wL = clamp( edge * 0.9 * ( 0.35 + 0.65 * drift ) + rim * 0.8 * ( 0.4 + 0.6 * drift ) + sunk * 0.5 + damp * 0.25 * drift, 0.0, 1.0 ) * mtOpen * ( 1.0 - 0.7 * mtCore );
    #ifdef MT_CONTACT
    wL = max( wL, ctL.x * 0.85 );
    #endif
    if ( wL > 0.01 ) layer( 4.0, xz, MT_TL, 1.93, smoothstep( 0.3, 0.7, nE ), aL, hL, nL, rL, oL );
  }
  #endif
  float sS = wS > 0.0 ? wS + hS * 0.5 : -9.0;
  float sM = wM > 0.02 ? wM + hM * 0.65 : -9.0;
  #ifdef MT_HB
  float sU = wU > 0.02 ? wU + mix( hU * 0.40, 0.34, mtFill ) : -9.0;
  float sG = wG > 0.02 ? wG + hG * 0.8 : -9.0;
  float sL = wL > 0.02 ? wL + hL * 0.7 : -9.0;
  float mx = max( max( max( sS, sM ), max( sU, sG ) ), sL ) - 0.14;
  #else
  float sU = wU > 0.02 ? wU + hU * 0.40 : -9.0;
  float sG = wG > 0.02 ? wG + hG * 0.45 : -9.0;
  float sL = wL > 0.02 ? wL + hL * 0.5 : -9.0;
  float mx = max( max( max( sS, sM ), max( sU, sG ) ), sL ) - 0.2;
  #endif
  float bS = max( sS - mx, 0.0 ), bM = max( sM - mx, 0.0 ), bU = max( sU - mx, 0.0 ), bG = max( sG - mx, 0.0 ), bL = max( sL - mx, 0.0 );
  float bt = bS + bM + bU + bG + bL + 1e-5; bS /= bt; bM /= bt; bU /= bt; bG /= bt; bL /= bt;
#ifdef MT_V4
  // GROUND V4 (tufted moss tile): the soil right at a tuft's foot stands in its shade - a contact line, so the tuft edge reads as
  // thickness and not as a cut-out. = non-moss texels whose moss score is just short of winning (the low skirt of a cushion)
  float mtTuft = ( 1.0 - bM ) * smoothstep( - 0.20, - 0.02, sM - max( max( sS, sU ), max( sG, sL ) ) ) * step( 0.03, wM ) * smoothstep( 0.18, 0.45, length( nM ) );   // round 5b: only on a pad's steep skirt (the moss tile's own slope), not over flat thin moss - a LINE, not a smear
#endif
#else
  float sS = wS > 0.0 ? wS + hS * 0.5 : -9.0;
  float sM = wM > 0.02 ? wM + hM * 0.65 : -9.0;
  float sU = wU > 0.02 ? wU + hU * 0.40 : -9.0;
  float sG = wG > 0.02 ? wG + hG * 0.45 : -9.0;
  float mx = max( max( sS, sM ), max( sU, sG ) ) - 0.2;
  float bS = max( sS - mx, 0.0 ), bM = max( sM - mx, 0.0 ), bU = max( sU - mx, 0.0 ), bG = max( sG - mx, 0.0 );
  float bt = bS + bM + bU + bG + 1e-5; bS /= bt; bM /= bt; bU /= bt; bG /= bt;
#endif

  // bank mud: silt lightened, its pebbles coated; pond floor: dark olive silt, deeper = darker, algal film
  float pebb = smoothstep( 0.32, 0.42, hU );
  vec3 aMud = mix( aU, vec3( 0.07, 0.064, 0.045 ) * ( 0.8 + 0.4 * nC ), pebb * 0.7 ) * vec3( 1.08, 1.04, 0.98 );
  float deep = smoothstep( -0.65, -1.35, vTW.y );
  vec3 aPond = aU * mix( vec3( 0.82, 0.86, 0.72 ), vec3( 0.55, 0.62, 0.46 ), deep );
  aPond = mix( aPond, vec3( 0.03, 0.04, 0.02 ), smoothstep( 0.55, 0.8, nC * 0.6 + nB * 0.4 ) * 0.35 );
  // the first 30 cm under water: a dark olive algal film over the silt (no pale submerged band at the edge)
  aPond = mix( aPond, vec3( 0.026, 0.034, 0.018 ) * ( 0.8 + 0.4 * nE ), ( 1.0 - smoothstep( uWaterY - 0.04, uWaterY - 0.32, vTW.y ) ) * 0.55 );
  vec3 aSilt = mix( aMud, aPond, under );
#ifdef MT_SILT
  // bank silt above the water (planner 11-05: the pondClient far bank read as one smooth sheen): dried crust / damp mud patches
  // (0.3-1.5 m noise + the silt's own height); no crust in the last ~5-18 cm above the waterline
  float mtSiN = texture2D( tNoise, xz * 1.3 + vec2( 0.29, 0.61 ) ).r * 0.7 + texture2D( tNoise, xz * 4.7 + vec2( 0.83, 0.13 ) ).g * 0.3;
  // v2 (parity A/B t5 + CPU probe: the pondClient shell slope sits 5-19 cm above the water, where v1 kept the crust out -> damp .62 / .45 only)
  float mtSiDry = smoothstep( 0.38, 0.64, mtSiN + 0.25 * ( hU - 0.5 ) ) * smoothstep( 0.02, 0.08, bankH ) * ( 1.0 - under );
  float mtSiDamp = texture2D( tNoise, xz * 2.9 + vec2( 0.47, 0.71 ) ).b;   // varies the damp floor (no single satin value)
  aSilt *= mix( 1.0, mix( 0.9, 1.08, mtSiDry ), 1.0 - under );
#endif
  aSilt = mix( aSilt, aS * vec3( 0.85, 0.82, 0.78 ), marg * ( 1.0 - under ) * 0.55 );   // margin silt: soil-coloured
  aG = mix( aG, aG * vec3( 0.5, 0.48, 0.44 ), marg );                                   // margin grit: dark, wet
  aG = mix( aG, aG * vec3( 0.6, 0.58, 0.52 ), beach );   // bank gravel is wet and silted, never a pale strip
  // moss slightly greyed toward the soil in the drier drifts
  aM = mix( aM, aS * 1.3, ( 1.0 - damp ) * 0.18 );
  // r5: moss species / vigour mosaic (deep green cushions, yellow-green Bryum, olive-brown dried tips in the open),
  // luminance kept: hue and saturation vary, the carpet no longer repeats one blotch
  {
    float hv = texture2D( tNoise, xz * 0.47 + 0.9 ).b, hw = texture2D( tNoise, xz * 1.7 + 0.35 ).r;
    vec3 tintM = mix( vec3( 0.78, 1.0, 0.78 ), vec3( 1.0 ), smoothstep( 0.25, 0.5, hv ) );
    tintM = mix( tintM, mix( vec3( 1.22, 1.1, 0.62 ), vec3( 1.12, 0.86, 0.62 ), smoothstep( 0.55, 0.8, nH ) ), smoothstep( 0.58, 0.82, hv ) * ( 1.0 - damp * 0.6 ) );
    tintM *= 0.82 + 0.3 * hw;
    float lm = dot( aM, vec3( 0.2126, 0.7152, 0.0722 ) );
    vec3 aM2 = aM * tintM;
    aM = aM2 * ( lm / max( dot( aM2, vec3( 0.2126, 0.7152, 0.0722 ) ), 1e-4 ) ) * ( 0.85 + 0.3 * hw );
  }
#ifdef MT_CTPOCKET
  aM *= mix( vec3( 1.0 ), vec3( 0.62, 0.64, 0.56 ), mtPk );   // v5: pocket moss is shaded, damp and browner (was a pale olive decal next to the 3-D cushions)
#endif
  // bare patches: compacted, darker, a little greyer soil (damp), smoother
  aS = mix( aS, aS * vec3( 0.8, 0.76, 0.7 ), bare * 0.7 );

  // hill flanks: dark wet leaf-mould humus (olive-brown, ~0.08 linear once wet) — never a bald brown mound —
  // coarser and greyer where it is stony; rain-wash rills running downhill
  float humus = hill * ( 1.0 - under ) * ( 0.75 + 0.25 * nC );
#ifdef MT_SOIL
  // look 4 (client 11-04, 'hill' rockery pockets still a smooth olive sheet): the old 70 % constant leaf-mould colour erased the
  // generated soil's detail -> take the leaf-mould HUE but keep the texel's own luminance structure (crumbs, fibres, leaf bits)
  aS = mix( aS, vec3( 0.068, 0.07, 0.044 ) * ( 0.82 + 0.36 * nE ) * ( dot( aS, vec3( 0.2126, 0.7152, 0.0722 ) ) / MT_SLUM ), humus * 0.85 );
#else
  aS = mix( aS, aS * 0.3 + vec3( 0.068, 0.07, 0.044 ) * ( 0.82 + 0.36 * nE ), humus );
#endif
  aS *= 1.0 - 0.18 * stony;
#ifdef MT_CTPOCKET
  if ( mtPk > 0.01 ) {
    // v5 (planner 11-05 box-1 review): the pocket humus keeps its AGGREGATE - crumb tops lighter, interstices darker (the soil layer's own
    // height, side-projected on the faces), damp / dry patches (side-projected 0.3-1 m noise), slightly warmer brown toward RT (lum-neutral)
    float mtAgg = mix( 0.72, 1.32, smoothstep( 0.3, 0.78, hS ) );
    float mtDd = texture2D( tNoise, mtPc * 0.9 + vec2( 0.17, 0.41 ) ).g * 0.65 + texture2D( tNoise, mtPc * 2.7 + vec2( 0.53, 0.07 ) ).b * 0.35;
    aS = mix( aS, aS * mtAgg * mix( 0.85, 1.18, smoothstep( 0.35, 0.7, mtDd ) ) * vec3( 1.1, 1.0, 0.82 ), mtPk );
  }
#endif
  // rain-wash rills running straight down the hill: polar parametrisation about the summit (seamless: an
  // integer number of noise tiles around the circle), so the pattern follows the fall line without swirls
  vec2 hq = xz - uHill.xy; float hr = length( hq );
  float rillW = hill * smoothstep( 0.1, 0.3, slope ) * ( 1.0 - smoothstep( uHill.z - 1.5, uHill.z + 0.5, hr ) ) * smoothstep( 2.4, 3.4, hr );
#ifdef MT_CTPOCKET
  rillW *= 1.0 - mtPk;   // pockets: no rain-wash rills on the faces between the stones (exposed without the carpet: a combed rug)
#endif
  vec2 rillN = vec2( 0.0 );
  if ( rillW > 0.01 ) {
    float th = atan( hq.y, hq.x ) * 0.15915494;
    vec2 rq = vec2( th * 2.0, hr / 96.0 + 0.13 );
    float r0 = texture2D( tNoise, rq ).b, r1 = texture2D( tNoise, rq + vec2( 0.004, 0.0 ) ).b;
    float rill = smoothstep( 0.52, 0.78, r0 );
    vec2 tang = vec2( - hq.y, hq.x ) / max( hr, 1e-3 );
    rillN = - tang * ( r1 - r0 ) * 3.5 * rillW;
    aS *= 1.0 - 0.12 * rill * rillW;
  }
#if defined( MT_SOIL ) && defined( PM_BAKE_SOIL )
  // stage-2 carry-over (PT only: g_nwBay bank soil 89 -> 99 L, westCourt 66 -> 75 L vs the stage-1 BEFORE, RT already = BEFORE):
  // under the traced open sky the bare soil / gravel reads paler -> a sky-visibility-weighted albedo trim in the PT bake
  { float mtSk = rainExposure( vTW, 0.6 ) * ( 1.0 - damp ) * ( 1.0 - under ); aS *= mix( 1.0, MT_SKY, mtSk ); aG *= mix( 1.0, MT_SKY, mtSk ); }
#endif
#if defined( MT_SOIL ) && defined( MT_MACRO )
  // look 3 (planner 11-04: at 3-8 m the open soil still read as the client's even pale 'shell' - the 0.8 m tile mips to its mean):
  // garden-scale break-up at 0.1-1.5 m on soil + path soil, about mean-neutral: damp / dry mottling, clods (albedo + a ~2 cm relief
  // in the normal), darker fines settled in the micro-hollows between them, warm / grey albedo patches (?mtmacro=0 off, ?mtmacrok)
  const float mcF = 2.3, mcD = 0.03;
  float mcA = texture2D( tNoise, xz * 1.1 + 0.19 ).g;
  float mcB = texture2D( tNoise, xz * mcF + 0.53 ).b, mcC = texture2D( tNoise, xz * 5.3 + 0.71 ).r;
  float mcBx = texture2D( tNoise, ( xz + vec2( mcD, 0.0 ) ) * mcF + 0.53 ).b, mcBz = texture2D( tNoise, ( xz + vec2( 0.0, mcD ) ) * mcF + 0.53 ).b;
  float mcDamp = smoothstep( 0.4, 0.7, mcA * 0.7 + nF * 0.3 );
  float mcClod = smoothstep( 0.45, 0.8, mcB * 0.8 + mcC * 0.2 );
  float mcHol = smoothstep( 0.45, 0.2, mcB * 0.7 + mcC * 0.3 );
  vec3 mcK = mix( vec3( 1.08, 1.07, 1.05 ), vec3( 0.8, 0.77, 0.74 ), mcDamp );
  mcK *= ( 1.0 + 0.14 * ( mcClod - 0.3 ) ) * ( 1.0 - 0.2 * ( mcHol - 0.25 ) );
  mcK *= mix( vec3( 1.0 ), vec3( 1.05, 0.99, 0.92 ), smoothstep( 0.45, 0.75, nH ) );
  mcK = mix( vec3( 1.0 ), mcK, MT_MACRO_K );
#ifdef MT_CTPOCKET
  mcK = mix( mcK, vec3( 1.0 ), mtPk * steep );   // pockets: the planar (xz) clods would smear down the faces
#endif
  aS *= mcK; aG *= mix( vec3( 1.0 ), mcK, 0.7 );
  vec2 mcN = - vec2( mcBx - mcB, mcBz - mcB ) * ( 0.02 * MT_MACRO_K / mcD );
#ifdef MT_CTPOCKET
  mcN *= 1.0 - mtPk * steep;
#endif
#endif
#ifdef MT_HARM
  // one colour family (client ref: 泥土和草地的色彩对比不要太突兀): soil pulled from red-brown toward the olive-brown of the moss
  // floor (luminance kept), more so next to the moss; the moss edge takes the soil's hue where it thins out
  {
    const vec3 LW = vec3( 0.2126, 0.7152, 0.0722 );
    vec3 hueO = vec3( 1.22, 1.0, 0.66 ); hueO /= dot( hueO, LW );
    float mNear = clamp( wM * 1.4, 0.0, 1.0 );
    aS = mix( aS, dot( aS, LW ) * hueO, MT_HARM_K * ( 0.45 + 0.55 * mNear ) );
    aG = mix( aG, dot( aG, LW ) * hueO, MT_HARM_K * 0.4 );
    float mEdge = clamp( 4.0 * bM * ( 1.0 - bM ), 0.0, 1.0 );
    vec3 hueS = aS / max( dot( aS, LW ), 1e-4 );
    aM = mix( aM, dot( aM, LW ) * hueS, 0.3 * mEdge );
  }
#endif
  tAlb = aS * bS + aM * bM + aSilt * bU + aG * bG;
#ifdef MT_LAYER
  tAlb += aL * bL;
#endif
  // margin: darker (wetter) with soil splash; trodden: compacted, a little greyer and darker, smoothed
  tAlb *= 1.0 - 0.16 * marg;
  tAlb = mix( tAlb, tAlb * vec3( 0.84, 0.76, 0.66 ), trod );
  // dark wet band along the waterline (capillary rise, algae: 10-15 cm, green-black), a pale dried silt line
  // just above it (last high water), and fine roots exposed in the upper bank where the soil has washed out
  float wline = ( 1.0 - smoothstep( uWaterY + 0.02, uWaterY + 0.12 + 0.06 * nC + 0.03 * nE, vTW.y ) ) * ( 1.0 - under );
  tAlb *= 1.0 - 0.5 * wline;
  tAlb = mix( tAlb, vec3( 0.016, 0.026, 0.012 ) * ( 0.8 + 0.5 * nE ), wline * 0.42 );
  float siltL = smoothstep( 0.11, 0.135, bankH + 0.02 * nE ) * ( 1.0 - smoothstep( 0.15, 0.2 + 0.04 * nC, bankH + 0.02 * nE ) );
  siltL *= bankMud * smoothstep( 0.3, 0.6, nB * 0.5 + nD * 0.5 );
  tAlb = mix( tAlb, vec3( 0.1, 0.095, 0.078 ) * ( 0.85 + 0.3 * nC ), siltL * 0.3 );
  vec2 rootN = vec2( 0.0 );
  {
    float rn = texture2D( tNoise, xz * 0.37 + vec2( 0.13, 0.71 ) ).r, rn2 = texture2D( tNoise, xz * 0.83 + vec2( 0.51, 0.29 ) ).g;
    float root = ( 1.0 - smoothstep( 0.004, 0.016, abs( rn - 0.5 ) ) ) * smoothstep( 0.55, 0.75, rn2 );
    root = max( root, ( 1.0 - smoothstep( 0.003, 0.01, abs( rn2 - 0.5 ) ) ) * smoothstep( 0.6, 0.8, rn ) * 0.8 );
    root *= bankMud * smoothstep( 0.12, 0.2, bankH ) * smoothstep( 0.3, 0.55, nE );
    tAlb = mix( tAlb, vec3( 0.032, 0.024, 0.016 ), root * 0.85 );
    rootN = vec2( rn - 0.5, rn2 - 0.5 ) * root * 0.6;
  }
#ifdef MT_CTPOCKET
  if ( mtPk > 0.01 ) {
    // pocket humus: fibres / fine roots (side-projected coordinates on the faces)
    float r1 = texture2D( tNoise, mtPc * 1.9 + vec2( 0.31, 0.77 ) ).r, r2 = texture2D( tNoise, mtPc * 4.1 + vec2( 0.63, 0.19 ) ).g;
    float fib = ( 1.0 - smoothstep( 0.006, 0.02, abs( r1 - 0.5 ) ) ) * smoothstep( 0.45, 0.7, r2 ) * mtPk * bS;
    // v5: exposed ROOT lines are lighter tan (dark lines vanished in the dark humus), fibres stay dark
    float rootL = ( 1.0 - smoothstep( 0.004, 0.014, abs( r2 - 0.5 ) ) ) * smoothstep( 0.35, 0.65, r1 ) * mtPk * bS;
    tAlb = mix( tAlb, vec3( 0.026, 0.019, 0.012 ), fib * 0.6 );
    tAlb = mix( tAlb, vec3( 0.105, 0.08, 0.05 ), rootL * 0.55 );
    rootN += vec2( r1 - 0.5, r2 - 0.5 ) * max( fib, rootL ) * 0.5;
  }
#endif
#ifdef MT_WET
  // GROUND step 1 (?mtwet): DRY roughness per layer - the texel roughness remapped, its per-component order kept
  rS = rS < 0.6 ? max( rS, 0.55 ) : mix( 0.88, 0.97, smoothstep( 0.6, 0.96, rS ) );   // soil .88-.97, mineral grains stay tiny glints
  rM = mix( 0.85, 0.95, smoothstep( 0.6, 0.9, rM ) );                                   // moss velvet .85-.95
  rU = mix( 0.75, 0.9, smoothstep( 0.35, 0.7, rU ) );                                   // silt .75-.90 dry (above water)
  rG = mix( 0.6, 0.95, smoothstep( 0.45, 0.85, rG ) );                                  // gravel .60-.95 per grain
  #ifdef MT_LAYER
  rL = mix( 0.65, 0.9, smoothstep( 0.4, 0.8, rL ) );                                    // litter .65-.90
  #endif
  tRough = rS * bS + rM * bM + mix( rU, max( rU, 0.88 ), under ) * bU + rG * bG;
#else
  tRough = rS * bS + rM * bM + mix( rU * 0.75, max( rU, 0.88 ), under ) * bU + rG * bG;
#endif
#ifdef MT_LAYER
  tRough += rL * bL;
#endif
  // moss cushion relief varies (flattened, matted patches; full cushions in places) — never a uniform terry-cloth
  vec2 tn = nS * bS + nM * bM * ( 0.45 + 0.55 * smoothstep( 0.25, 0.75, nC * 0.6 + nA * 0.4 ) ) + nU * bU * mix( 1.0, 0.6, under ) + nG * bG + rillN * ( bS + bG ) + rootN;
#ifdef MT_CTPOCKET
  tn += nS * bS * 0.6 * mtPk;   // v5: the crumb relief reads on the pocket faces (x1.6)
#endif
#ifdef MT_MACRO
  tn += mcN * ( bS + bG ) * ( 1.0 - under );   // look 3: the clods' relief
#endif
#ifdef MT_LAYER
  tn += nL * bL;
  tn *= 1.0 - 0.55 * trod * ( 1.0 - 0.6 * mtSh );   // the pushed-aside stones of the band edge keep their relief
#else
  tn *= 1.0 - 0.55 * trod;
#endif
  tAO = oS * bS + oM * bM + oU * bU + oG * bG;
#ifdef MT_CTPOCKET
  tAO *= 1.0 - 0.25 * mtPk;   // pocket humus sits in the shade of the stones and cushions
#endif
#ifdef MT_LAYER
  tAO += oL * bL;
#endif
#if defined( MT_V4 ) && defined( MT_LAYER )
  tAO *= 1.0 - 0.50 * mtTuft; tAlb *= 1.0 - 0.12 * mtTuft;   // the tuft contact line: shade + damp soil at the pad's foot (round 5: a dark skirt line on the soil side)
#endif
  // r5: moss cushions in 3-D (two clump scales, 6-14 cm): bulging tops, dark crevices between the clumps, and broken
  // edges where the cushion meets bare soil — a relief, not a flat printed carpet
  if ( bM > 0.02 ) {
    vec2 cq = xz * 7.5, cq2 = xz * 15.0 + 0.4;
    float c0 = texture2D( tNoise, cq * 0.0625 ).g, cx = texture2D( tNoise, ( cq + vec2( 0.4, 0.0 ) ) * 0.0625 ).g, cz = texture2D( tNoise, ( cq + vec2( 0.0, 0.4 ) ) * 0.0625 ).g;
    float d0 = texture2D( tNoise, cq2 * 0.0625 ).b, dx = texture2D( tNoise, ( cq2 + vec2( 0.4, 0.0 ) ) * 0.0625 ).b, dz = texture2D( tNoise, ( cq2 + vec2( 0.0, 0.4 ) ) * 0.0625 ).b;
    float clump = c0 * 0.6 + d0 * 0.4;
    vec2 cg = ( vec2( cx - c0, cz - c0 ) * 0.6 + vec2( dx - d0, dz - d0 ) * 0.4 ) * 1.6;
    float fp = 1.0 - smoothstep( 0.03, 0.12, fwidth( xz.x ) * 15.0 );   // fade the relief by pixel footprint
#ifdef PM_BAKE_FP
    fp = 1.0;   // r7 s2 (PT bake only, photomode/bake.js ?pmbakefp): the tracer resolves the cushions at the bake texel
  #ifdef PM_BAKE_C0
    // r7 s2 (PT bake only, ?pmbakefpg): gate by the PICTURE's pixel footprint (distance to the nearest shot camera x pixel
    // angle), not the bake texel, and never on steep banks (the xz relief streaks down the fall line)
    {
      float pmD = distance( vTW, PM_BAKE_C0 );
    #ifdef PM_BAKE_C1
      pmD = min( pmD, distance( vTW, PM_BAKE_C1 ) );
    #endif
    #ifdef PM_BAKE_C2
      pmD = min( pmD, distance( vTW, PM_BAKE_C2 ) );
    #endif
      fp = ( 1.0 - smoothstep( 0.03, 0.12, pmD * PM_BAKE_PXA * 15.0 ) ) * ( 1.0 - steep );
    }
  #endif
#endif
    tn = mix( tn, tn - cg, bM * fp * 0.6 );
    tAO *= mix( 1.0, 0.78 + 0.22 * smoothstep( 0.3, 0.62, clump ), bM * fp );
    tAlb *= mix( 1.0, 0.9 + 0.15 * smoothstep( 0.35, 0.7, clump ), bM * fp );
  }
  // macro colour variation (large soft patches), darker in damp hollows
  tAlb *= 0.84 + 0.32 * nA * nB + 0.1 * ( nC - 0.5 );
  tAlb *= 1.0 - 0.22 * damp * ( 1.0 - bM );

  // outer ground: dulls toward a dark neutral and loses relief with distance; tFogMix pre-blends the lit
  // result toward the fog colour so the plain dissolves into the haze behind the neighbouring roofs
  float far = smoothstep( 4.0, 45.0, dOut );
  tAlb = mix( tAlb, vec3( 0.055, 0.058, 0.05 ) * ( 0.85 + 0.3 * nA ), far * 0.65 );
  tn *= 1.0 - far * 0.75;
  tFogMix = smoothstep( 8.0, 115.0, dOut ) * 0.82 * ( 1.0 - 0.4 * smoothstep( 3.0, 14.0, vTW.y ) );

  // rain: wet darkening (porosity per layer) + puddles in flat, bare, trodden spots (never under water)
  float expo = rainExposure( vTW, 0.6 );
  float wet = uWetness * mix( 0.35, 1.0, expo ) * ( 1.0 - under );
  wet = max( wet, uWetness * max( marg * 0.95, trod * 0.8 ) * ( 1.0 - under ) );
  float por = 0.55 * bS + 0.35 * bM + 0.7 * bU + 0.45 * bG;
#ifdef MT_LAYER
  por += 0.4 * bL;
#endif
#ifdef MT_WET
  // GROUND step 1: wetness by CAVITY and HEIGHT as the rain level rises - (a) the pores darken first, (b) a water level climbs the micro
  // relief: below it a film (darker, roughness .32), above it damp but rough; (c) puddles / (d) the dark rim below. The rest stays rough.
  float mtWh = hS * bS + hM * bM + hU * bU + hG * bG;
  #ifdef MT_LAYER
  mtWh += hL * bL;
  #endif
  float mtCav = 1.0 - clamp( tAO, 0.0, 1.0 );
#ifdef MT_FILM
  // GROUND V2 (?mtfilm): TWO-LAYER wetness, same order (pores -> lows -> puddles -> rim). SUBSTRATE: darker (x.70 dense .. x.55 porous)
  // and more saturated, its roughness stays the dry one (floor = dry x .9 below). WATER: a separate film (coat lobe, IOR 1.33) where the
  // water level stands above the micro height - broken grain-sized films first, joined in the lows, a mirror only in puddles.
  float mtDryR = tRough;
  vec2 mtDx = dFdx( xz ), mtDy = dFdy( xz );
  float mtMa = max( length( mtDx ), length( mtDy ) ), mtMi = max( min( length( mtDx ), length( mtDy ) ), mtMa / 16.0 );
  #ifdef MT_GAB
  float mtLq = log2( max( sqrt( mtMa * mtMi ), 1e-6 ) * float( textureSize( tGAB, 0 ).x ) );
  #else
  float mtLq = log2( max( sqrt( mtMa * mtMi ), 1e-6 ) * float( textureSize( tGA, 0 ).x ) );
  #endif
  #ifdef MT_PTLOD
  mtLq += mtLodB;
  #endif
  float mtHsd = bS * mtHsAt( 0, mtLq - log2( TILE_S ) ) * mtRf( 0 ) + bM * mtHsAt( 1, mtLq - log2( TILE_M ) ) * mtRf( 1 ) + bU * mtHsAt( 2, mtLq - log2( TILE_U ) ) * mtRf( 2 ) + bG * mtHsAt( 3, mtLq - log2( TILE_G ) ) * mtRf( 3 );
  float mtWm = bS * mtHmAt( 0, hS ) + bM * mtHmAt( 1, hM ) + bU * mtHmAt( 2, hU ) + bG * mtHmAt( 3, hG );   // metres about the mean surface
  #if defined( MT_LAYER ) && defined( MT_TL )
  mtHsd += bL * mtHsAt( 4, mtLq - log2( MT_TL ) ) * mtRf( 4 ); mtWm += bL * mtHmAt( 4, hL );
  #endif
  float mtHw, mtLw; mtFilmAt( mtWm, wet, mtHsd, mtLw, mtHw ); mtLw *= ( 1.0 - under ) * ( 1.0 - 0.85 * bM );   // moss holds the water inside its cushions: no surface film
  float mtWs = smoothstep( 0.0, 0.6, wet ), mtPorN = clamp( por * 1.6, 0.3, 1.0 );
  tAlb *= 1.0 - mix( 0.30, 0.45, mtPorN ) * mtWs * clamp( 1.0 - MT_FILM_CAV * clamp( mtWm / 0.0011, - 2.0, 2.0 ), 0.35, 1.65 );   // film8: darker in the lows, the crumb tops stay lighter (same mean)
  tAlb *= ( 1.0 - 0.15 * smoothstep( 0.0, 0.3, wet ) * smoothstep( 0.1, 0.6, mtCav ) * mtPorN ) * ( 1.0 - 0.12 * mtLw );
  { float mtLu = dot( tAlb, vec3( 0.2126, 0.7152, 0.0722 ) ); tAlb = max( mix( vec3( mtLu ), tAlb, 1.0 - 0.15 * mtWs ), vec3( 0.0 ) ); }   // the matte look shows the bare recipe colour (no sky veil): a boost turned the soil orange (t16), so 15 % LESS
  tRough *= 1.0 - 0.05 * wet;
  mtFilmCov = mtLw;
#else
  tAlb *= 1.0 - 0.40 * smoothstep( 0.0, 0.3, wet ) * smoothstep( 0.1, 0.6, mtCav ) * clamp( por * 1.6, 0.3, 1.0 );
  float mtHw = 0.55 * smoothstep( 0.15, 1.0, wet );
  float mtLw = ( 1.0 - smoothstep( mtHw - 0.10, mtHw + 0.03, mtWh ) ) * smoothstep( 0.15, 0.4, wet ) * ( 1.0 - under );
  tAlb *= ( 1.0 - 0.32 * mtLw ) * ( 1.0 - 0.10 * wet * ( 1.0 - mtLw ) );
  tRough = mix( tRough * ( 1.0 - 0.05 * wet ), 0.32, 0.85 * mtLw );
#endif
#else
  tAlb *= mix( 1.0, 0.58, wet * por );
  tRough = mix( tRough, tRough * mix( 0.6, 0.8, bS + bM ), wet );
#endif
#ifdef MT_CONTACT
  // contact damp band: the fines at the foot of the object stay wet (darker, a little less rough, no film); drip line darker
  tAlb *= ( 1.0 - 0.25 * ctW.x * ( 1.0 - bM * 0.6 ) ) * ( 1.0 - 0.15 * ctL.y );
  tRough = max( tRough - 0.15 * ctW.x, 0.05 );
#endif
#ifdef MT_REFL
#ifdef MT_WET
#ifdef MT_FILM
  float mtWH = 0.0, mtTop = 0.0;   // GROUND V2: the water is the coat lobe; the substrate keeps its roughness floor in the wet lows too
#else
  float mtWH = mtLw, mtTop = 0.0;   // GROUND step 1 supersedes the look-4 wet hollows (same role downstream: the wet lows)
#endif
#else
  // look 4 (client 11-04: not a smooth uniform wet sheen): the rain is held in the MICRO-HOLLOWS of the soil / path soil / bank silt /
  // litter (the low texels of each layer's own height) -> darker and glossy there, small sharp broken highlights; the crumb / stone
  // tops stay matte even when wet (porous); the per-component roughness of the texel stack (quartz, leaf bits) passes through
  // coverage: MT_REFL_C scales every hollow threshold (t7: 1.0 ran the glints along the connected hollow network = white streaks at
  // g_gardenia -> 0.7 keeps only the deepest, isolated pools; t13 11-05: .7 still left sky glints on the wet pebbles of the gardenia hollow (gap1 PT 36 specks vs before 2) -> default .35 (11, RT 46); ?mtreflcov)
  const float wc = MT_REFL_C;
  float mtWH = bS * smoothstep( 0.42 * wc, 0.18 * wc, hS ) + bG * smoothstep( 0.4 * wc, 0.15 * wc, hG ) + bU * ( 1.0 - under ) * smoothstep( 0.45 * wc, 0.2 * wc, hU );
  float mtTop = bS * smoothstep( 0.55, 0.8, hS ) + bG * smoothstep( 0.55, 0.8, hG );
  // moss: damp hollows between the cushions glint a little, the cushion tips stay matte (no satin skin over the carpet)
  mtWH += bM * 0.6 * smoothstep( 0.4 * wc, 0.15 * wc, hM ); mtTop += bM * smoothstep( 0.5, 0.75, hM );
  #ifdef MT_LAYER
  mtWH += bL * smoothstep( 0.35 * wc, 0.12 * wc, hL );
  #endif
  #ifdef MT_SILT
  mtTop += bU * ( 1.0 - under ) * max( smoothstep( 0.5, 0.75, hU ), mtSiDry * 0.6 );   // bank silt: pebble / crust tops stay matte
  #endif
  mtWH = clamp( mtWH, 0.0, 1.0 ) * wet; mtTop = clamp( mtTop, 0.0, 1.0 ) * wet;
  tAlb *= 1.0 - 0.3 * mtWH;
  tRough = mix( tRough, MT_REFL_WR, mtWH );
  tRough = mix( tRough, max( tRough, 0.8 ), mtTop );
#endif
#endif
#ifdef MT_CTPOCKET
  tRough = mix( tRough, max( tRough, 0.62 ), mtPk );   // pockets: damp, never a glossy film
#endif
  float pudN = nD * 0.65 + nB * 0.35;
  float wetPud = smoothstep( 0.4, 0.9, uWetness ) * expo * flatness * ( 1.0 - under ) * ( 1.0 - bankMud ) * ( 1.0 - bM );
  float pud = smoothstep( 0.69, 0.75, pudN + 0.02 * nE ) * outer * smoothstep( 0.4, 0.9, pave ) * ( 1.0 - smoothstep( 4.0, 7.0, dOut ) ) * wetPud;
#ifdef MT_PUD
  pud *= smoothstep( 0.0008, 0.003, vLow );   // r7 s3 matint: the outer-lane noise puddles too only where the ground dips
#endif
  // garden ground: rain stands only in REAL low spots (vLow: the vertex sits below its ~0.45 m surroundings;
  // trodden hollows, junction corners), with a broken noise edge; the old noise puddles need a slight dip too
  float holD = vLow + ( nE - 0.5 ) * 0.004 + ( nB - 0.5 ) * 0.003;
#ifdef MT_PUDWARP
  holD += mtPw;
#endif
#ifdef MT_MESO
  // GROUND V3 + V2 (?mtmeso): the water stands to a LEVEL - its outline is a height contour of the relief (the meso lumps / clods /
  // trodden dips and, under the film, the grain), not the per-vertex hollow measure alone, whose contours are straight 16 cm
  // segments (the 'polygonal puddle'). The base meso height: the relief's own gate, no puddle floor / collar yet (they follow from pud)
  {
    float mtMg0 = ( 1.0 - under ) * ( 1.0 - outer ) * smoothstep( 0.02, 0.15, dPv );
  #ifdef MT_CONTACT
    { vec4 ctM0 = contactAt( xz ); mtMg0 *= smoothstep( 0.05, 0.30, min( ctM0.x, ctM0.y ) ); }
  #endif
    float mtShore = mtMesoHG( xz, vec4( clamp( 1.0 - max( wU, wG ), 0.0, 1.0 ) * mix( 1.0, 0.5, clamp( wM, 0.0, 1.0 ) ) * ( 1.0 - bankMud ), trod, 0.0, 0.0 ), vec4( mtMg0, 0.0, 1.0, 0.0 ), 0.0 ).x;
  #ifdef MT_FILM
    mtShore += mtWm;   // + the grain (metres about the layer mean)
  #endif
    holD -= 0.25 * mtShore * smoothstep( 0.0015, 0.0045, holD );   // only round REAL hollows: an isolated meso low does not become a pool
  }
#endif
#ifdef MT_WET
  // GROUND step 1 (c): mirror water only in the LARGE depressions - the puddle threshold falls as the rain rises; (d) its dark damp rim
  float mtPt = mix( 0.0075, 0.0045, smoothstep( 0.4, 1.0, uWetness ) );
  float hol = smoothstep( mtPt - 0.0015, mtPt + 0.0005, holD );
  float holHalo = smoothstep( mtPt - 0.0035, mtPt - 0.0012, holD );
#else
  float hol = smoothstep( 0.0045, 0.0075, holD );        // standing water: a crisp edge
  float holHalo = smoothstep( 0.0028, 0.0055, holD );   // narrow saturated mud rim at the waterline
#endif
#ifdef MT_PUD
  pud = max( pud, smoothstep( 0.705, 0.76, pudN + 0.02 * nE ) * pave * ( 1.0 - outer ) * wetPud * 0.85 * smoothstep( 0.0025, 0.0055, vLow ) );
#else
  pud = max( pud, smoothstep( 0.705, 0.76, pudN + 0.02 * nE ) * pave * ( 1.0 - outer ) * wetPud * 0.85 * smoothstep( -0.001, 0.004, vLow ) );
#endif
  float wetPudG = smoothstep( 0.4, 0.9, uWetness ) * expo * smoothstep( 0.86, 0.97, N0.y ) * ( 1.0 - under ) * ( 1.0 - bankMud ) * ( 1.0 - 0.85 * bM );
  float holK = wetPudG * ( 1.0 - outer ) * clamp( 0.35 + trod + marg * 0.6, 0.0, 1.0 );
  pud = max( pud, hol * holK );
#ifdef MT_PUD
  {
    // the water stands up to a level: grains / stones / leaves above it poke through the puddle edge (shoreline follows the grain)
    float hComb = hS * bS + hM * bM + hU * bU + hG * bG + hL * bL;
    float pud0 = pud;
    pud *= smoothstep( - 0.04, 0.06, pud * 1.2 - 0.2 - hComb );
    // what pokes through the standing water is soaked: darker (look 2 had pale dry pebble discs in the g_nwBay puddle)
    tAlb *= 1.0 - 0.35 * clamp( pud0 - pud, 0.0, 1.0 );
  }
#endif
#ifdef MT_WET
  tAlb *= 1.0 - 0.38 * holHalo * holK;                      // (d) dark damp rim
#ifdef MT_FILM
  {   // GROUND V2: the water level rises toward the standing water (the film joins around the rim); the puddle itself is all film
    float mtRim = holHalo * holK, mtC2, mtL2;
    mtFilmAt( mtWm - MT_FILM_RIM * mtRim * mtRim, max( wet, 0.6 * mtRim ), mtHsd, mtC2, mtL2 );   // film8: the level stands ~1 spread higher right at the rim (4 mm x rim flooded the whole halo with joined film)
    mtFilmCov = max( max( mtFilmCov, mtC2 * mtRim ), pud );
  }
  #ifdef MT_SILT
  // bank silt: the waterline strip is saturated in any weather (capillary), the damp band above it partly, the dry crust not at all
  {   // film8: the damp band holds water in its grain hollows only (level + 1.2 mm), the waterline strip is mostly film (+ 4 mm) - no flat veil
    float mtC3, mtL3, mtSiLv = mix( 0.0012 * ( 1.0 - mtSiDry ) * smoothstep( 0.3, 0.7, mtSiDamp ), 0.004, 1.0 - smoothstep( 0.015, 0.045, bankH ) );
    mtFilmAt( mtWm - mtSiLv, max( wet, 0.6 ), mtHsd, mtC3, mtL3 );
    mtFilmCov = max( mtFilmCov, bU * ( 1.0 - under ) * mtC3 * smoothstep( 0.0, 0.0004, mtSiLv ) );
  }
  #endif
#else
  tRough = mix( tRough, 0.45, holHalo * holK );
#endif
#else
  tAlb *= 1.0 - 0.16 * holHalo * holK;
  tRough = mix( tRough, tRough * 0.55, holHalo * holK );
#endif
  float halo = smoothstep( 0.62, 0.72, pudN ) * wetPud * pave;
  tAlb *= 1.0 - 0.15 * halo;
#ifdef PM_BAKE_PUD
  // r7 s2 W5a (PT bake only, photomode/bake.js ?pmbakepud): the tracer near-mirrors the bright overcast sky in a 0.04 film on
  // the bumpy 16 cm mesh (pale smooth sheet): darker wet albedo, a satin water film, part of the ground relief kept (textured)
  #ifdef PM_BAKE_PUD_FLOOR
  #ifndef MT_PUDFLOOR_A
    #define MT_PUDFLOOR_A 0.80   // t21 11-11: .50 -> .80 (the bottom reads through the water; planner)
    #define MT_PUDFLOOR_S 1.15
    #define MT_PUDFLOOR_SP 0.10
  #endif
  // specular intensity of this ground texel for the tracer (1 = as today): under water the interface is water / mineral, F0 .0035
  // instead of .04 - the baked floor's own 4 % lobe was ~0.6 x the wet bank's luminance, neutral grey (parity's frame 11-11 01:30Z)
  pmPudSpec = mix( 1.0, MT_PUDFLOOR_SP, pud );   // (a global, declared next to tAlb: the bake tail reads it at the end of main)
  {   // the floor UNDER a traced puddle plane (photomode/puddles.js) = the wet substrate seen through the water: dark, saturated, matte,
      // its relief kept; deeper = darker and lower in contrast (slightly turbid). No baked film lobe: the plane is the only mirror
    float pmDp = smoothstep( 0.0, 0.012, holD - 0.0045 ) * pud;
    vec3 pmFl = tAlb * MT_PUDFLOOR_A; float pmLu = dot( pmFl, vec3( 0.2126, 0.7152, 0.0722 ) );
    pmFl = max( mix( vec3( pmLu ), pmFl, MT_PUDFLOOR_S ), vec3( 0.0 ) );
    pmFl = mix( pmFl, mix( pmFl * 0.72, vec3( 0.020, 0.018, 0.014 ), 0.45 ), pmDp );
    tAlb = mix( tAlb, pmFl, pud );
    tRough = mix( tRough, max( tRough, 0.85 ), pud );
    tn = mix( tn, tn * mix( 0.8, 0.5, pmDp ), pud );
  }
  #else
  tAlb = mix( tAlb, tAlb * PM_BAKE_PUD_A, pud );
  tRough = mix( tRough, PM_BAKE_PUD_R, pud );
  #ifdef MT_FILM
  tn = mix( tn, vec2( 0.0 ), smoothstep( 0.3, 0.8, pud ) );   // film8b: standing water is LEVEL in the traced bake too (half the relief here = the lumpy glossy sheet of t17)
  #else
  tn = mix( tn, tn * PM_BAKE_PUD_N, pud );
  #endif
  #endif
#else
  tAlb = mix( tAlb, tAlb * 0.45, pud );
#ifdef MT_FILM
  tn = mix( tn, tn * 0.5, pud );   // GROUND V2: the ground under the standing water keeps half its relief (seen through the film)
#else
  tRough = mix( tRough, 0.04, pud );
  tn = mix( tn, vec2( 0.0 ), pud );
#endif
#endif
  tPud = pud;
  // post-wetness roughness floor: wet moss & leaf litter stay velvety, bank mud satin, pond floor matte
#ifdef MT_LAYER
  float mtUF = 0.5;
  #ifdef MT_SILT
  mtUF = mix( mix( mix( 0.55, 0.75, smoothstep( 0.3, 0.7, mtSiDamp ) ), 0.82, mtSiDry ), 0.45, 1.0 - smoothstep( 0.015, 0.045, bankH ) );   // v2: crust .82 / damp .55-.75 / saturated last ~4 cm .45
  #endif
#ifdef MT_WET
  // GROUND step 1: the post-wetness floor keeps the DRY-ish ground rough (the wet lows / puddles are spared below via mtWH / pud)
#ifdef MT_FILM
  tFloor = ( bM * 0.84 + bS * 0.84 * MT_FILM_SR / 0.9 + bG * 0.55 * MT_FILM_SR / 0.9 + bU * mix( mtUF, 0.88, under ) + bL * 0.62 ) * ( 1.0 - pud );   // film8: ?mtfilmsr
#else
  tFloor = ( bM * 0.84 + bS * 0.84 + bG * 0.55 + bU * mix( mtUF, 0.88, under ) + bL * 0.62 ) * ( 1.0 - pud );
#endif
#else
  tFloor = ( bM * 0.68 + bS * 0.56 + bG * 0.38 + bU * mix( mtUF, 0.88, under ) + bL * 0.6 ) * ( 1.0 - pud );
#endif
  #ifdef MT_REFL
  tFloor *= 1.0 - mtWH;   // look 4: the water-filled micro-hollows keep their gloss (the floor stays on the tops / moss)
  #endif
  #ifdef MT_CONTACT
  tFloor = max( tFloor - 0.15 * ctW.x, 0.0 );
  #endif
#else
  tFloor = ( bM * 0.68 + bS * 0.56 + bG * 0.38 + bU * mix( 0.5, 0.88, under ) ) * ( 1.0 - pud );
#endif   // r5: moss 0.6 -> 0.68 (no frosted sheen on the cushion relief)
#ifdef MT_FILM
  // GROUND V2: the substrate never gets glossier than its dry roughness x .9 (wet lows, damp bands, rims, puddle floors)
  #ifdef PM_BAKE_PUD
  tFloor = max( tFloor, mtDryR * MT_FILM_SR * ( 1.0 - pud ) );   // (the PT bake keeps its own puddle film: photomode/bake.js ?pmbakepud)
  #else
  tFloor = max( tFloor, mtDryR * MT_FILM_SR );
  #endif
#endif
#ifdef PM_BAKE_SOIL
  // r7 s2 cleanup G1 (PT bake only, photomode/bake.js ?pmbakesoil=a,r): under the traced overcast sky the open wet bare soil reads
  // +14..23 L over RT (pale low-saturation 'milky' lawn patches; RT dims it with its ambient / spec occlusion): wet bare soil, bank
  // mud and gravel (never moss, puddles or the pond floor) get a darker wet albedo (x a) and a rougher film (floor r: less sky sheen)
  {
    float pmSo = clamp( ( bS + bG + bU * ( 1.0 - under ) ) * wet, 0.0, 1.0 ) * ( 1.0 - pud ) * ( 1.0 - under );
  #if defined( PM_BAKE_SOIL_D1 ) && defined( PM_BAKE_SC0 )
    // only the ground near the shot camera(s) (the meter lifts it); the far lawns (overview) already read darker than RT
    float pmSD = distance( vTW, PM_BAKE_SC0 );
    #ifdef PM_BAKE_SC1
    pmSD = min( pmSD, distance( vTW, PM_BAKE_SC1 ) );
    #endif
    #ifdef PM_BAKE_SC2
    pmSD = min( pmSD, distance( vTW, PM_BAKE_SC2 ) );
    #endif
    pmSo *= 1.0 - smoothstep( PM_BAKE_SOIL_D0, PM_BAKE_SOIL_D1, pmSD );
  #endif
  #ifdef MT_REFL
    pmSo *= 1.0 - mtWH;   // look 4: the PT near-camera soil floor (.85) only on the tops, never on the wet micro-hollows
  #endif
  #ifdef MT_CONTACT
    pmSo *= 1.0 - 0.18 * ctW.x;   // contact damp band: floor .85 -> ~.7 at the foot
  #endif
    tAlb *= mix( 1.0, PM_BAKE_SOIL_A, pmSo );
    tFloor = max( tFloor, PM_BAKE_SOIL_R * pmSo );
  }
#endif
#ifdef MT_SOIL
  // r7 s3 matint: physical relief (m, about each layer's mid height) of the blended layers, for a PT near-camera displacement
  // capture (hook request on NOTES: a bake mode that reads tHgt). Not used by the live shader.
  float tHgt = ( ( hS - 0.5 ) * MT_RS * bS + ( hU - 0.5 ) * MT_RU * bU + ( hG - 0.5 ) * MT_RG * bG + ( hM - 0.5 ) * 0.02 * bM ) * ( 1.0 - tPud );
  #ifdef MT_LAYER
  tHgt += ( hL - 0.5 ) * MT_RL * bL * ( 1.0 - tPud );
  #endif
#endif
#if defined( MT_MESO ) || defined( MT_BAKE_H )
  // GROUND V3: the meso relief from the LOW-FREQUENCY weights (never the per-grain blend), gated off at paving stones, contact feet
  // (contact's fillet owns the last 5-30 cm), under water and in the outer lanes; flat silted floor in the static puddle basins
  vec3 mtMs;
  float mtBk = 0.0;   // soft-bank band (?mtpudwarp=2), 0 otherwise
  {
    float mtMg = ( 1.0 - under ) * ( 1.0 - outer ) * smoothstep( 0.02, 0.15, dPv ), mtDrip = 0.0;
    float mtMoss = clamp( wM, 0.0, 1.0 ), mtBareS = clamp( 1.0 - max( wU, wG ), 0.0, 1.0 );
  #ifdef MT_CONTACT
    { vec4 ctM = contactAt( xz ); mtMg *= smoothstep( 0.05, 0.30, min( ctM.x, ctM.y ) ); mtDrip = ( 1.0 - smoothstep( 0.03, 0.10, ctM.w ) ) * mtBareS; }
  #endif
    float mtClod = mtBareS * mix( 1.0, 0.5, mtMoss ) * ( 1.0 - bankMud );
    float mtRl = smoothstep( 0.05, 0.16, slope ) * ( 1.0 - smoothstep( 0.45, 0.7, slope ) ) * mtBareS * ( 1.0 - 0.6 * mtMoss );
  #ifdef MT_PUDWARP
    float mtBasW = mtPw;   // the basin follows the same organic outline as the puddle
  #else
    float mtBasW = 0.0;
  #endif
    float mtBas = smoothstep( 0.0030, 0.0075, vLow + ( nE - 0.5 ) * 0.004 + ( nB - 0.5 ) * 0.003 + mtBasW ) * smoothstep( 0.86, 0.97, N0.y ) * ( 1.0 - under )
                * ( 1.0 - bankMud ) * ( 1.0 - 0.85 * mtMoss ) * ( 1.0 - outer ) * clamp( 0.35 + trod + marg * 0.6, 0.0, 1.0 );
    // the LIVE standing-water outline (before the grains poke through): flat floor inside it, a collar just outside. Parity's puddle
    // planes take their level from the displaced ground (>= 5 mm deep where pud > .5, the collar never below the coarse ground)
    float mtMsPB = hol * holK;
    float mtMsFlr = max( 0.6 * mtBas, smoothstep( 0.30, 0.50, mtMsPB ) ), mtMsRim = smoothstep( 0.04, 0.20, mtMsPB ) * ( 1.0 - smoothstep( 0.30, 0.50, mtMsPB ) );
  #ifdef MT_PUDBANK
    // SOFT BANK (?mtpudwarp=2; parity's profile 11-10: a tenth of the shore is a 7-9 mm wall inside the first cm): the ground sinks to
    // the silted floor over a band ~5 x wider than the water's edge, and the collar is 1.5 mm, not 4
    mtBk = smoothstep( 0.0015, 0.0062, holD ) * smoothstep( 0.15, 0.45, holK );
    mtMsFlr = max( mtMsFlr, mtBk ); mtMsRim *= 0.4; mtMsCol = 0.0015;
  #endif
    mtMs = mtMesoHG( xz, vec4( mtClod, trod, mtRl, mtMsFlr ), vec4( mtMg, mtDrip, N0.xz / max( length( N0.xz ), 1e-4 ) ), mtMsRim );
    {   // root ridges round the trunks: added AFTER the contact gate (they live in the fillet's strip and beyond it)
      vec3 mtRt = vec3( 0.0 );
      for ( int i = 0; i < MT_TREE_N; i ++ ) {
        if ( i >= uMtTreeN ) break;
        vec4 mtT = uMtTrees[ i ], mtTb = uMtTreesB[ i ]; vec2 mtTp = xz - mtT.xy; float mtTr = mtT.z + 1.1 * mtTb.z;
        if ( dot( mtTp, mtTp ) < mtTr * mtTr ) mtRt += mtMsRoots( mtTp, mtT.z, mtT.w, mtTb.x, mtTb.y, mtTb.z, mtTb.w );
      }
      mtMs += mtRt * ( ( 1.0 - under ) * ( 1.0 - outer ) * smoothstep( 0.02, 0.15, dPv ) * ( 1.0 - mtMsFlr ) );
    }
  }
#endif
#ifdef MT_BAKE_H
  #ifdef MT_SOIL
  mtBakeH = vec4( tHgt, mtMs.x, tPud, 1.0 );
  #ifdef MT_PUDBANK
  mtBakeH.x *= 1.0 - 0.6 * mtBk;   // soft bank: the grain relief fades toward the water (a silted margin)
  #endif
  #else
  mtBakeH = vec4( 0.0, mtMs.x, tPud, 1.0 );
  #endif
#endif
  // tangent frame from the geometric normal
  vec3 T = normalize( vec3( 1.0, 0.0, 0.0 ) - N0 * N0.x );
  vec3 B = normalize( vec3( 0.0, 0.0, 1.0 ) - N0 * N0.z );
  float nz = sqrt( max( 0.0, 1.0 - dot( tn, tn ) ) );
#ifdef MT_MESO
  {   // GROUND V3 (?mtmeso): the meso relief tilts the SHADING normal only (the 16 cm mesh, collision and plant heights are unchanged)
    float mtMfp = max( fwidth( xz.x ), fwidth( xz.y ) );
  #if defined( PM_BAKE_C0 ) && defined( PM_BAKE_PXA )
    {   // PT bake: fwidth is the bake texel there -> use the PICTURE's ground footprint at the nearest shot camera, so the baked tilt fades like the live frame
      vec3 pmV = PM_BAKE_C0 - vTW; float pmL = length( pmV );
      float pmF = pmL * PM_BAKE_PXA / max( dot( pmV / max( pmL, 1e-4 ), N0 ), 0.1 );
    #ifdef PM_BAKE_C1
      pmV = PM_BAKE_C1 - vTW; pmL = length( pmV ); pmF = min( pmF, pmL * PM_BAKE_PXA / max( dot( pmV / max( pmL, 1e-4 ), N0 ), 0.1 ) );
    #endif
    #ifdef PM_BAKE_C2
      pmV = PM_BAKE_C2 - vTW; pmL = length( pmV ); pmF = min( pmF, pmL * PM_BAKE_PXA / max( dot( pmV / max( pmL, 1e-4 ), N0 ), 0.1 ) );
    #endif
      mtMfp = max( mtMfp, pmF );
    }
  #endif
  #ifdef MT_PUDBANK
    tn *= 1.0 - 0.4 * mtBk; tAlb *= 1.0 - 0.18 * mtBk * ( 1.0 - tPud );   // soft bank: smoother grain and a wet, darker margin
  #endif
    float mtMf = nz * ( 1.0 - smoothstep( 0.04, 0.16, mtMfp ) );
  #if defined( MT_FILM ) && defined( PM_BAKE )
    mtMf *= 1.0 - smoothstep( 0.3, 0.8, tPud );   // film8b: no meso tilt under standing water in the traced bake (one lobe there: the water surface)
  #endif
    tNW = normalize( T * ( tn.x - mtMs.y * mtMf ) + B * ( tn.y - mtMs.z * mtMf ) + N0 * nz );
  #ifndef MT_MESO_NOAO
    // ... and as OCCLUSION: under an overcast sky the tilt alone shows nothing. The lows between the lumps and the crease at a clod's
    // foot see less sky. MT_MESO_NOAO = off (tiles of a displaced patch: the geometry shadows itself)
    tAO *= 1.0 - 0.40 * mtMf * ( 1.0 - smoothstep( - 0.009, 0.003, mtMs.x ) ) * ( 1.0 - tPud );
  #endif
  }
#else
  tNW = normalize( T * tn.x + B * tn.y + N0 * nz );
#endif
#ifdef CT_FILLET
  tNW = ctFilletNormal( vTW, tNW );   // contact's soil fillet at rock / root / plinth feet (?ctfillet): normal only, none below the water line + 2 cm
#endif
#ifdef MT_FILM
  {
    mtFilmCov = clamp( mtFilmCov, 0.0, 1.0 ) * MT_FILM_K;   // ?mtfilmk (1): 0 = the wet substrate without the film
  #ifndef PM_BAKE
    // grain masking (live view only; the tracer does its own per hit): at grazing angles the isolated films hide behind the crumbs
    float mtNV = clamp( dot( normalize( cameraPosition - vTW ), N0 ), 0.02, 1.0 ), mtTn2 = ( 1.0 - mtNV * mtNV ) / ( mtNV * mtNV );
    float mtSl = bS * mtSlT[ 0 ] + bM * mtSlT[ 1 ] + bU * mtSlT[ 2 ] + bG * mtSlT[ 3 ];
    #ifdef MT_LAYER
    mtSl += bL * mtSlT[ 4 ];
    #endif
    float mtVis = 2.0 / ( 1.0 + sqrt( 1.0 + 4.0 * mtSl * mtSl * mtTn2 ) );   // Smith G1 (GGX), alpha = 2 x rms slope: the lows are masked harder than the mean surface
    mtFilmCov *= mix( mtVis, 1.0, smoothstep( 0.6, 0.95, mtFilmCov ) );          // joined water is not masked
  #endif
    mtFilmR = mtFilmRough( mtFilmCov );
    mtFilmN = normalize( mix( mix( N0, tNW, 0.15 * ( 1.0 - mtFilmCov ) ), vec3( 0.0, 1.0, 0.0 ), max( smoothstep( 0.3, 0.8, tPud ), smoothstep( 0.7, 0.95, mtFilmCov ) * smoothstep( 0.90, 0.98, N0.y ) ) ) );   // the isolated films keep a little of the grain tilt (menisci); film8: standing water and joined film on near-level ground are LEVEL (world up) - ONE rule with parity's PT coat (groundpt.js), where the base normal is a coarse face normal
    mtSubF0 = bS * 0.025 + bM * 0.035 + bU * 0.03 + bG * 0.04;
    #ifdef MT_LAYER
    mtSubF0 += bL * 0.045;
    #endif
    mtSubSpec = mix( 1.0, clamp( tAO, 0.0, 1.0 ), 0.5 + 0.5 * mtWs );   // the substrate's specular is cut in the cavities, fully when wet
    mtFilmSky = mix( 0.25, 1.0, expo );
  }
#endif
#ifdef MT_BAKE_WT
  {   // GROUND step 2: low-frequency masks for parity's bake passes - final weights, and the final / raw ratio (all the low-frequency logic)
    vec3 mtRaw = mtA0S * bS + mtA0M * bM + mtA0U * bU + mtA0G * bG;
    float mtRr = rS * bS + rM * bM + rU * bU + rG * bG;   // the texel roughness incl. the ?mtwet remap = what mtPtGround returns
  #ifdef MT_LAYER
    mtRaw += aL * bL; mtRr += rL * bL;   // litter: raw texel (its layer() call is the only write before the blend)
  #endif
    mtBakeW = vec4( bS, bM, bU, bG );
    mtBakeI1 = vec4( wS, wM, wU, wG ) / 1.25;
  #ifdef MT_LAYER
    mtBakeI2 = vec4( wL / 1.25, wet, under, steep );
  #else
    mtBakeI2 = vec4( 0.0, wet, under, steep );
  #endif
    mtBakeT = vec4( clamp( log2( max( tAlb, vec3( 1e-5 ) ) / max( mtRaw, vec3( 1e-5 ) ) ) / 8.0 + 0.5, 0.0, 1.0 ), clamp( 0.5 + max( tRough, tFloor ) - mtRr, 0.0, 1.0 ) );
  }
#endif
#ifdef MT_BAKE_RO
  {
    float mtRr2 = rS * bS + rM * bM + rU * bU + rG * bG;
  #ifdef MT_LAYER
    mtRr2 += rL * bL;
  #endif
    mtBakeRo = clamp( 0.5 + 0.5 * ( max( tRough, tFloor ) - mtRr2 ), 0.0, 1.0 );
  }
#endif
#ifdef MT_DEBUG_SPEC
  tAlb = vec3( 0.0 );   // ?mtdebug=spec: reflectance only (ground albedo 0: what is left is specular, RT and the PT bake alike)
#endif
#ifdef MT_DEBUG_ROUGH
  tAlb = vec3( pow( max( tRough, tFloor ), 2.2 ) ) * 0.6; tRough = 1.0; tFloor = 1.0;   // ?mtdebug=rough: the final roughness as grey, matte
#endif
#ifdef MT_DEBUG_LAYER
  // ?mtdebug=layer (review only): dominant layer as colour - silt RED, gravel BLUE, soil GREY, moss GREEN, litter YELLOW; puddle WHITE; matte
  tAlb = bU * vec3( 0.6, 0.05, 0.03 ) + bG * vec3( 0.03, 0.08, 0.6 ) + bS * vec3( 0.22 ) + bM * vec3( 0.04, 0.45, 0.04 ) + bL * vec3( 0.5, 0.42, 0.0 );
  tAlb = mix( tAlb, vec3( 0.8 ), tPud ); tRough = 1.0; tFloor = 1.0;
#endif
#if defined( MT_DEBUG_SILT ) && defined( MT_SILT )
  // ?mtdebug=silt&mtsilt=1 (review only): R = crust mask, G = saturated waterline strip (last ~12 cm), B = bankMud weight; matte
  tAlb = vec3( mtSiDry, 1.0 - smoothstep( 0.015, 0.045, bankH ), bankMud ) * 0.6; tRough = 1.0; tFloor = 1.0;
#endif
#if defined( MT_DEBUG_FILM ) && defined( MT_FILM )
  // ?mtdebug=film (review only, with ?mtfilm=1): the film coverage as grey, joined water (> .6) tinted blue; matte, no coat
  tAlb = vec3( mtFilmCov, mtFilmCov, mix( mtFilmCov, 1.0, step( 0.6, mtFilmCov ) ) ) * 0.6; tRough = 1.0; tFloor = 1.0; mtFilmCov = 0.0;
#endif
  diffuseColor.rgb = tAlb;
}
`;

const NORMAL_CODE = /* glsl */`
if ( tPud > 0.01 ) {
  tRip = tgRipples( vTW.xz, uTime, 0.1 + 0.9 * uRain ) * 0.22;
#ifdef PM_BAKE_RIP
  tRip *= PM_BAKE_RIP;   // r7 s2 W5a (PT bake only): one frozen ripple snapshot, aliased at the bake texel
#endif
#ifdef MT_FILM
  mtFilmN = normalize( mix( mtFilmN, normalize( vec3( - tRip.x, 1.0, - tRip.y ) ), tPud ) );   // GROUND V2: the ripples are on the film
#else
  tNW = normalize( mix( tNW, normalize( vec3( - tRip.x, 1.0, - tRip.y ) ), tPud ) );
#endif
}
normal = normalize( ( viewMatrix * vec4( tNW, 0.0 ) ).xyz );
`;
// puddles mirror the ground-plane reflection (rendered by the water module) where the ground is near its plane
// (r5: applied AFTER lights_fragment_end on the accumulated indirect specular, so fx gi's late radiance override,
// inserted right before lights_fragment_end, can no longer wipe the puddle mirror)
const REFL_CODE = /* glsl */`
#if defined( RE_IndirectSpecular )
#ifdef MT_FILM
clearcoatSpecularIndirect *= mtFilmSky;   // GROUND V2: the film mirrors the sky only where the sky is open (eaves / canopies: rain exposure)
#endif
if ( tPud > 0.01 && uGroundReflValid > 0.5 ) {
  vec4 rp = uGroundReflMatrix * vec4( vTW, 1.0 );
  vec2 ruv = rp.xy / max( rp.w, 1e-4 ) + tRip * 0.03;
  float inside = step( 0.0, ruv.x ) * step( ruv.x, 1.0 ) * step( 0.0, ruv.y ) * step( ruv.y, 1.0 );
  float nearPlane = 1.0 - smoothstep( 0.05, 0.22, abs( vTW.y - uGroundReflY ) );
#ifdef MT_FILM
  vec3 gRefl = texture2D( uGroundReflMap, ruv ).rgb * EnvironmentBRDF( geometryClearcoatNormal, geometryViewDir, material.clearcoatF0, material.clearcoatF90, material.clearcoatRoughness );
  #ifdef MT_PUDSKY
  {   // RT -> PT (planner 11-11): the mirrored SKY in standing water as bright as the tracer's environment makes it; keyed on sky-like samples
      // (mirrored leaves / stone stay dark), capped for lamps and lit windows
    float mtSl = dot( texture2D( uGroundReflMap, ruv ).rgb, vec3( 0.2126, 0.7152, 0.0722 ) ), mtFl = max( dot( uFogColor, vec3( 0.2126, 0.7152, 0.0722 ) ), 1e-4 );
    float mtPk = MT_PUDSKY;
    #ifdef MT_PUDSKY_Z
    // t21: the tracer mirrors more sky looking straight down (pool / bank 1.39) than at the 45 degree client view (1.04); one gain cannot meet both
    mtPk = mix( MT_PUDSKY, MT_PUDSKY_Z, pow( clamp( ( dot( geometryViewDir, ( viewMatrix * vec4( 0.0, 1.0, 0.0, 0.0 ) ).xyz ) - 0.70 ) / 0.28, 0.0, 1.0 ), 1.8 ) );   // six-point fit, tools/edit_pudsky3.py
    #endif
    gRefl *= 1.0 + ( mtPk - 1.0 ) * smoothstep( 0.35, 0.7, mtSl / mtFl ) * min( 1.0, 1.5 * mtFl / max( mtSl, 1e-4 ) );
  }
  #endif
  clearcoatSpecularIndirect = mix( clearcoatSpecularIndirect, gRefl, clamp( tPud * 1.2, 0.0, 1.0 ) * inside * nearPlane );
#else
  vec3 gRefl = texture2D( uGroundReflMap, ruv ).rgb * EnvironmentBRDF( normal, geometryViewDir, material.specularColor, material.specularF90, material.roughness );
  #ifdef MT_PUDSKY
  {   // RT -> PT (planner 11-11): the mirrored SKY in standing water as bright as the tracer's environment makes it; keyed on sky-like samples
      // (mirrored leaves / stone stay dark), capped for lamps and lit windows
    float mtSl = dot( texture2D( uGroundReflMap, ruv ).rgb, vec3( 0.2126, 0.7152, 0.0722 ) ), mtFl = max( dot( uFogColor, vec3( 0.2126, 0.7152, 0.0722 ) ), 1e-4 );
    float mtPk = MT_PUDSKY;
    #ifdef MT_PUDSKY_Z
    // t21: the tracer mirrors more sky looking straight down (pool / bank 1.39) than at the 45 degree client view (1.04); one gain cannot meet both
    mtPk = mix( MT_PUDSKY, MT_PUDSKY_Z, pow( clamp( ( dot( geometryViewDir, ( viewMatrix * vec4( 0.0, 1.0, 0.0, 0.0 ) ).xyz ) - 0.70 ) / 0.28, 0.0, 1.0 ), 1.8 ) );   // six-point fit, tools/edit_pudsky3.py
    #endif
    gRefl *= 1.0 + ( mtPk - 1.0 ) * smoothstep( 0.35, 0.7, mtSl / mtFl ) * min( 1.0, 1.5 * mtFl / max( mtSl, 1e-4 ) );
  }
  #endif
  reflectedLight.indirectSpecular = mix( reflectedLight.indirectSpecular, gRefl, clamp( tPud * 1.2, 0.0, 1.0 ) * inside * nearPlane );
#endif
}
#endif
`;

// >>> MT_FILM
// GROUND V2 (?mtfilm): after lights_physical_fragment - the substrate's specular and the water film as three's clearcoat lobe
const FILM_LIGHT = /* glsl */`
material.specularColor = vec3( mtSubF0 ) * mtSubSpec; material.specularColorBlended = material.specularColor; material.specularF90 = mtSubSpec;
material.clearcoat = mtFilmCov; material.clearcoatRoughness = clamp( mtFilmR, 0.0525, 1.0 ); material.clearcoatF0 = vec3( 0.02 ); material.clearcoatF90 = 1.0;
`;
// <<< MT_FILM
// >>> MT_MESO
// GROUND V3 root ridges (MT_MESO_GLSL mtMsRoots): the trunks as shared uniforms of every terrain program that compiles the meso
const MT_TREE_N = 64;
const MT_TREE_UNIFORMS = { uMtTrees: { value: Array.from({ length: MT_TREE_N }, () => new THREE.Vector4()) }, uMtTreesB: { value: Array.from({ length: MT_TREE_N }, () => new THREE.Vector4()) }, uMtTreeN: { value: 0 } };
/** Fill the trunk list from ctx.registry.trees (the trees module publishes it when it is built). Returns the number of trunks. */
export function mtFillTrees(ctx) {
  const list = [];
  try {
    for (const T of ctx.registry?.trees?.trees || []) for (const st of T.stems || []) {
      const tr = st.trunk; if (!tr || st.lvl !== 0 || !(st.rad?.[0] >= 0.05) || !(st.pts?.length >= 2)) continue;
      const Tn = new THREE.Vector3().subVectors(st.pts[1], st.pts[0]).normalize();
      // the first ring frame of trees/mesh.js (appendBark): the buttress lobes are cos( k th + phase ) in THAT ring angle
      const N = Math.abs(Tn.y) < 0.92 ? new THREE.Vector3().crossVectors(Tn, new THREE.Vector3(0, 1, 0)).normalize() : new THREE.Vector3().crossVectors(Tn, new THREE.Vector3(1, 0, 0)).normalize();
      const B = new THREE.Vector3().crossVectors(Tn, N).normalize();
      const k = tr.roots || 5, sg = N.x * B.z - N.z * B.x < 0 ? -1 : 1, c = st.pts[0].clone().addScaledVector(Tn, 0.3);   // the stem starts 0.3 m below the tree base
      const r0 = st.rad[0] * (1 + (tr.flare || 0));
      list.push([c.x, c.z, r0, k, sg * (tr.phase || 0) - k * Math.atan2(N.z, N.x), Math.min(0.03, Math.max(0.008, 0.055 * r0 * (1 + 2 * (tr.butt || 0)))), Math.min(1.0, Math.max(0.35, 3 * r0)), ((Math.round(c.x * 8) * 73 + Math.round(c.z * 8) * 151) % 997 + 997) % 997]);
    }
  } catch (e) { console.warn('[matint] root ridges: tree data not readable', e); list.length = 0; }
  list.sort((a, b) => b[2] - a[2]);
  const n = Math.min(MT_TREE_N, list.length);
  for (let i = 0; i < n; i++) { const t = list[i]; MT_TREE_UNIFORMS.uMtTrees.value[i].set(t[0], t[1], t[2], t[3]); MT_TREE_UNIFORMS.uMtTreesB.value[i].set(t[4], t[5], t[6], t[7]); }
  MT_TREE_UNIFORMS.uMtTreeN.value = n;
  return n;
}
// <<< MT_MESO
const MARGIN_DEFAULT = (() => { const t = new THREE.DataTexture(new Uint8Array([255, 0, 0, 255]), 1, 1); t.needsUpdate = true; return t; })();
/**
 * The ground material. tex = bakeTerrainTextures() result.
 */
/** r7 s3 matint switches -> GLSL #defines ('' = the old program). ?mtsoil=1 (tex.mt: new layers + tiles), ?mtsky=<k> (0.78, open-soil
 *  sky trim), ?mtmacro=0|1 (garden-scale soil break-up, default on with mtsoil) + ?mtmacrok=<k>,
 *  ?mtrefl=0|1 (look 4 per-component reflectance + wet micro-hollows, default on with mtsoil) + ?mtreflwr=<r>, ?mtdebug=spec|rough, ?mtlayer=1 (all layer logic) with ?mttrod / ?mthb / ?mtpud / ?mtleaf / ?mtharm=0|1 single overrides, ?mtharmk=<k>,
 *  ?mtreflcov=<k> (wet-hollow coverage, 0.35; 0.7 = look 4b as rendered in t11), ?mtcontact=1 (contact-field layers near rock / trunk / built footprints; default off).
 *  Injected into the shader source in onBeforeCompile (photomode clones copy the material without its .defines). */
export function mtDefines(ctx, tex) {
  const P = ctx.params || new URLSearchParams();
  const f = (v) => { const t = String(+v); return /[.e]/.test(t) ? t : t + '.0'; };
  const num = (k, d) => { const v = parseFloat(P.get(k)); return Number.isFinite(v) ? v : d; };
  const d = [];
  const mt = tex.mt && !tex.mt.error ? tex.mt : null;
  if (mt) {
    d.push('MT_SOIL', `MT_TS ${f(tex.soil.tile)}`, `MT_TU ${f(tex.silt.tile)}`, `MT_TG ${f(tex.gravel.tile)}`, `MT_SKY ${f(Math.min(1.2, Math.max(0.5, num('mtsky', 0.78))))}`);
    if (mt.layers.moss) d.push(`MT_TM ${f(tex.moss.tile)}`);
    if (/_v4/.test(mt.layers.moss?.recipe || '')) d.push('MT_V4');   // MT_V4+ the tufted moss tile is in layer 1 (?mtv4): the tuft contact line
    const rl = (k, def) => f(+(((mt.layers[k]?.reliefMM ?? def * 1000) / 1000).toFixed(5)));
    d.push(`MT_RS ${rl('soil', 0.016)}`, `MT_RU ${rl('silt', 0.022)}`, `MT_RG ${rl('gravel', 0.012)}`, `MT_RL ${rl('litter', 0.01)}`);
    if (P.get('mtmacro') !== '0') d.push('MT_MACRO', `MT_MACRO_K ${f(Math.min(2, Math.max(0, num('mtmacrok', 1))))}`);
    if (P.get('mtrefl') !== '0') d.push('MT_REFL', `MT_REFL_WR ${f(Math.min(0.9, Math.max(0.05, num('mtreflwr', 0.3))))}`, `MT_REFL_C ${f(Math.min(1.5, Math.max(0.2, num('mtreflcov', 0.35))))}`);
    if (P.has('mtptlod') && P.get('mtptlod') !== '0') d.push('MT_PTLOD', `MT_PTLOD_K ${f(Math.min(2, Math.max(0.1, num('mtptlod', 1))))}`);   // F_soil flicker: PT-bake footprint LOD bias (DEFAULT OFF)
    if (P.get('mtwet') === '1') d.push('MT_WET');   // r7 s3 GROUND step 1: roughness + wetness by height / cavity (DEFAULT OFF)
    if (P.get('mtfilm') === '1' || (P.get('mtwet') === '1' && P.get('mtfilm') !== '0')) { if (!d.includes('MT_WET')) d.push('MT_WET'); const hst = tex.mt?.hstat; d.push('MT_FILM', 'MT_FILM_K ' + f(Math.min(1, Math.max(0, num('mtfilmk', 1)))), 'MT_FILM_LV ' + (Math.min(4, Math.max(0.2, num('mtfilmlv', 1.5))) / 1000).toFixed(5), ...(P.has('mtfilmrim') ? ['MT_FILM_RIM ' + (Math.min(6, Math.max(0, num('mtfilmrim', 1.2))) / 1000).toFixed(5)] : []), ...(P.has('mtfilmcav') ? ['MT_FILM_CAV ' + f(Math.min(1, Math.max(0, num('mtfilmcav', 0.3))))] : []), ...(P.has('mtfilmsr') ? ['MT_FILM_SR ' + f(Math.min(1, Math.max(0.5, num('mtfilmsr', 0.9))))] : []), 'MT_FILM_HM ' + (hst?.hm || new Array(5).fill(0.5)).map((x) => x.toFixed(4)).join(','), 'MT_FILM_HS ' + (hst ? hst.hs : new Array(40).fill(0)).map((x) => x.toFixed(4)).join(','), 'MT_FILM_SL ' + (hst ? hst.sl : new Array(5).fill(0.3)).map((x) => x.toFixed(4)).join(','), 'MT_FILM_SD ' + ['soil', 'moss', 'silt', 'gravel', 'litter'].map((n) => (hst?.layers?.[n]?.hStd ?? 0.12).toFixed(4)).join(',')); }   // GROUND V2 two-layer wetness (DEFAULT OFF; implies mtwet). The wetness GROUP switch is ?mtwet=1 = step 1 + this film; ?mtwet=1&mtfilm=0 = step 1 alone (white glints: bisecting only)
    if (P.get('mtsilt') !== '0') d.push('MT_SILT');   // r7 s3 matint bank silt reflectance v2: DEFAULT ON since 11-09 (parity t18; ?mtsilt=0 = old)
    d.push(`MT_SLUM ${f(+Math.max(0.005, mt.layers.soil?.oldMean ?? 0.03).toFixed(5))}`);   // soil layer mean linear luminance (the hill tint)
  }
  // ?mtdebug=spec|rough also on switch-off pages (the BEFORE reflectance view)
  if (P.get('mtdebug') === 'spec') d.push('MT_DEBUG_SPEC');
  if (P.get('mtdebug') === 'rough') d.push('MT_DEBUG_ROUGH');
  if (tex.arrays?.groundAB) d.push('MT_GAB', `MT_GBO ${f(tex.arrays.gabOff)}`);   // GROUND step 2: ?pmgroundpt pages read ONE ground array
  if (P.get('mtstoch') === '1') d.push('MT_STOCH');   // r7 s3 GROUND step 2a: stochastic tiling of the layer lookups (DEFAULT OFF)
  if (P.get('mtmeso') === '1') d.push('MT_MESO');   // r7 s3 GROUND V3: meso relief in the RT terrain normal (DEFAULT OFF)
  if (P.get('mtpudwarp') === '1') d.push('MT_PUDWARP', 'MT_PUDWARP_K ' + Math.min(3, Math.max(0, parseFloat(P.get('mtpudwarpk') ?? '1') || 0)).toFixed(3));   // MT_PUDWARP+ organic puddle / basin outline (DEFAULT OFF)
  if (P.get('mtpudwarp') === '2') d.push('MT_PUDWARP', 'MT_PUDWARP_K ' + Math.min(3, Math.max(0, parseFloat(P.get('mtpudwarpk') ?? '1') || 0)).toFixed(3), 'MT_PUDBANK');   // MT_PUDWARP+ value 2 = the outline + the soft bank (meso / bake-height pages)
  if (P.get('mtpudsky') !== '0') { const psV = (P.get('mtpudsky') ?? '2,4').split(','), psC = (x) => Math.min(12, Math.max(1, parseFloat(x) || 1)).toFixed(3); d.push('MT_PUDSKY ' + psC(psV[0])); if (psV.length > 1) d.push('MT_PUDSKY_Z ' + psC(psV[1])); }   // MT_PUDWARP+ RT standing water mirrors the sky K x brighter (RT -> PT, planner 11-11): DEFAULT ON (K 2,4) since 11-11, ?mtpudsky=0 restores
  if (P.has('mtpudfloor')) { const pfV = (P.get('mtpudfloor') || '').split(',').map(parseFloat), pfC = (x, dv, hi) => (Number.isFinite(x) ? Math.min(hi, Math.max(0, x)) : dv).toFixed(3); d.push('MT_PUDFLOOR_A ' + pfC(pfV[0], 0.5, 1), 'MT_PUDFLOOR_S ' + pfC(pfV[1], 1.15, 3), 'MT_PUDFLOOR_SP ' + pfC(pfV[2], 0.1, 1)); }   // MT_PUDWARP+ lookdev knob of the floor under a traced puddle plane: albedo factor, saturation, specular scale (planes-on bakes only)
  if (P.get('mtdebug') === 'layer') d.push('MT_DEBUG_LAYER');
  if (P.get('mtdebug') === 'bakewt') d.push('MT_BAKE_WT', 'MT_TEX_LOD', 'MT_TEX_FP', 'MT_PT_GROUND');   // review only: compile the PT-side layer path + bake masks in the live shader
  if (P.get('mtdebug') === 'silt') d.push('MT_DEBUG_SILT');
  if (P.get('mtdebug') === 'film') d.push('MT_DEBUG_FILM');
  const layerOn = P.get('mtlayer') !== '0';   // client 11-05: DEFAULT ON (?mtlayer=0 = old)
  const sw = (k) => (P.has(k) ? P.get(k) !== '0' : layerOn);
  const subs = { MT_TROD: sw('mttrod'), MT_HB: sw('mthb'), MT_PUD: sw('mtpud'), MT_LEAF: sw('mtleaf') && !!(mt && tex.litter), MT_HARM: sw('mtharm'),
    MT_CONTACT: P.get('mtcontact') !== '0' };   // r7 s3 contact hook: own switch; client 11-05 DEFAULT ON (?mtcontact=0 = off)
  if (Object.values(subs).some(Boolean)) {
    d.push('MT_LAYER');
    for (const [k, on] of Object.entries(subs)) if (on) d.push(k);
    if (subs.MT_CONTACT && CONTACT_UNIFORMS.tCtPocket) d.push('MT_CTPOCKET');   // contact's ?ctpocket map is on this page (stone pockets)
    if (subs.MT_CONTACT && FILLET_ON) d.push('CT_FILLET');   // contact's ?ctfillet soil fillet: RT terrain normal only (DEFAULT OFF)
    if (subs.MT_LEAF) d.push(`MT_TL ${f(tex.litter.tile)}`);
    if (subs.MT_HARM) d.push(`MT_HARM_K ${f(Math.min(1, Math.max(0, num('mtharmk', 0.35))))}`);
  }
  return d.length ? d.map((x) => '#define ' + x).join('\n') + '\n' : '';
}

// the terrain shader writing a mask ('W' = mtBakeW, 'T' = mtBakeT) or any vec4 GLSL expression instead of the lit colour (capture / review)
function groundVariant(ctx, tex, groundMat, cap, capDefs = []) {
  const mm = makeGroundMaterial(ctx, tex, { capture: cap, capDefs });
  mtFillTrees(ctx);
  for (const [kk, u] of Object.entries(groundMat.userData.terrainUniforms)) if (mm.userData.terrainUniforms[kk]) mm.userData.terrainUniforms[kk].value = u.value;
  return mm;
}
// r7 s3 GROUND step 3: the 5 cm top-down capture of the terrain shader (one atlas: left W, right T) for contact's mtGroundAt
function captureGround(ctx, tex, groundMat, gwt, gwtB) {
  const t0 = performance.now(), R = ctx.renderer, sx = TILE.maxX - TILE.minX, sz = TILE.maxZ - TILE.minZ, CS = 0.05;
  const w = Math.round(sx / CS), h = Math.round(sz / CS);
  const meshes = []; ctx.scene.traverse((o) => { if (o.isMesh && o.material === groundMat) meshes.push(o); });
  if (!meshes.length) { console.warn('[matint] ground capture: no terrain mesh in the scene yet'); return null; }
  const rt = new THREE.WebGLRenderTarget(2 * w, h, { type: THREE.UnsignedByteType, format: THREE.RGBAFormat, depthBuffer: true, stencilBuffer: false,
    minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false });
  rt.texture.colorSpace = THREE.NoColorSpace; rt.texture.name = 'mtGroundWT';
  const cx = (TILE.minX + TILE.maxX) / 2, cz = (TILE.minZ + TILE.maxZ) / 2;
  const cam = new THREE.OrthographicCamera(-sx / 2, sx / 2, sz / 2, -sz / 2, 0.1, 400);
  cam.position.set(cx, 200, cz); cam.up.set(0, 0, -1); cam.lookAt(cx, 0, cz); cam.updateMatrixWorld(); cam.updateProjectionMatrix();
  const mats = { W: groundVariant(ctx, tex, groundMat, 'W'), T: groundVariant(ctx, tex, groundMat, 'T') };
  const scene = new THREE.Scene(), clones = [];
  for (const o of meshes) { o.updateWorldMatrix(true, false); const c = new THREE.Mesh(o.geometry, mats.W); c.matrixAutoUpdate = false; c.matrix.copy(o.matrixWorld); c.frustumCulled = false; scene.add(c); clones.push(c); }
  const prev = R.getRenderTarget(), prevAuto = R.autoClear, cc = new THREE.Color(); R.getClearColor(cc); const ca = R.getClearAlpha();
  R.autoClear = true;
  // outside the terrain: W = plain soil, T = neutral (ratio 1, no roughness offset)
  for (const [kk, x0, col, al] of [['W', 0, 0xff0000, 0], ['T', w, 0x808080, 128 / 255]]) {
    for (const c of clones) c.material = mats[kk];
    rt.viewport.set(x0, 0, w, h); rt.scissor.set(x0, 0, w, h); rt.scissorTest = true;
    R.setClearColor(col, al); R.setRenderTarget(rt); R.render(scene, cam);
  }
  R.setRenderTarget(prev); R.autoClear = prevAuto; R.setClearColor(cc, ca);
  mats.W.dispose(); mats.T.dispose();
  gwt.value = rt.texture; gwtB.set(TILE.minX, TILE.maxZ, 1 / sx, -1 / sz);
  console.log('[matint] ground capture ' + JSON.stringify({ w: 2 * w, h, meshes: clones.length, ms: Math.round(performance.now() - t0) }));
  return rt.texture;
}

export function makeGroundMaterial(ctx, tex, opt = {}) {
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, metalness: 0, name: 'terrain_ground' });
  const mtDefs = mtDefines(ctx, tex);
  m.userData.mtDefines = mtDefs;
  const ctOn = /#define MT_CONTACT\s/.test(mtDefs);   // the GLSL + uniforms of the contact field only on ?mtcontact pages
  const env = ctx.env.uniforms;
  const uniforms = {
    ...(tex.arrays.groundAB ? { tGAB: { value: tex.arrays.groundAB } } : { tGA: { value: tex.arrays.groundA }, tGB: { value: tex.arrays.groundB } }),   // GROUND step 2: one array on ?pmgroundpt pages
    tNoise: { value: ctx.noiseTexture },
    uWaterY: { value: ctx.layout.WATER_Y },
    uHill: { value: new THREE.Vector3(ctx.layout.HILL.center[0], ctx.layout.HILL.center[1], ctx.layout.HILL.footR) },
    // r3b paving-margin / trodden texture (set after the paving is built: terrain.js); default = far from paving
    tMargin: { value: MARGIN_DEFAULT }, uMarginB: { value: new THREE.Vector4(0, 0, 1, 1) },
  };
  m.userData.terrainUniforms = uniforms;
  const shared = ['uWetness', 'uRain', 'uTime', 'uFogColor', 'uRainOccMap', 'uRainOccBounds', 'uRainOccValid', 'uGroundReflMap', 'uGroundReflMatrix', 'uGroundReflY', 'uGroundReflValid'];
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, uniforms);
    if (ctOn) Object.assign(sh.uniforms, CONTACT_UNIFORMS);
    Object.assign(sh.uniforms, MT_TREE_UNIFORMS);   // MT_MESO+ root ridges: three entries, only read by programs that compile the meso (MT_MESO / MT_BAKE_H)
    if (ctOn && FILLET_ON) Object.assign(sh.uniforms, FILLET_UNIFORMS);   // CT_FILLET+
    for (const k of shared) if (env[k]) sh.uniforms[k] = env[k];
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\n' + VERT_PARS)
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n' + VERT_MAIN);
    let fs = sh.fragmentShader;
    const pars = (opt.capture ? '#define MT_BAKE_WT\n#define MT_BAKE_RO\n' + (opt.capDefs || []).map((x) => '#define ' + x + '\n').join('') : '') + mtDefs + FRAG_PARS.replace('__OCC__', occGlsl(fs)) + (ctOn ? CONTACT_GLSL + (FILLET_ON ? FILLET_NORMAL_GLSL : '') + CONTACT_GROUND_GLSL : '');
    fs = fs.replace('#include <common>', '#include <common>\n' + pars)
      .replace('#include <map_fragment>', '#include <map_fragment>\n' + FRAG_MAP)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = tRough;')
      .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\n' + NORMAL_CODE)
      .replace('#include <lights_physical_fragment>', 'roughnessFactor = max( roughnessFactor, tFloor );\n#include <lights_physical_fragment>')
      .replace('#include <lights_fragment_end>', '#include <lights_fragment_end>\n' + REFL_CODE)
      .replace('#include <aomap_fragment>', '#include <aomap_fragment>\nreflectedLight.indirectDiffuse *= tAO; reflectedLight.indirectSpecular *= mix( 1.0, tAO, 0.6 );')
      .replace('#include <opaque_fragment>', 'outgoingLight = mix( outgoingLight, uFogColor, tFogMix );\n#include <opaque_fragment>');
    if (opt.capture) fs = fs.replace('#include <dithering_fragment>', '#include <dithering_fragment>\ngl_FragColor = ' + (opt.capture === 'W' ? 'mtBakeW' : opt.capture === 'T' ? 'vec4( mtBakeT.rgb, mtBakeRo )' : opt.capture) + ';');   // GROUND step 3: the capture pass writes the masks
    // >>> MT_FILM
    if (/#define MT_FILM\n/.test(mtDefs)) {   // GROUND V2: the water film = three's own clearcoat lobe driven per pixel (no sampler, no material class change)
      fs = '#define USE_CLEARCOAT\n' + fs
        .replace('#include <clearcoat_normal_fragment_maps>', '#include <clearcoat_normal_fragment_maps>\nclearcoatNormal = normalize( ( viewMatrix * vec4( mtFilmN, 0.0 ) ).xyz );')
        .replace('#include <lights_physical_fragment>', '#include <lights_physical_fragment>\n' + FILM_LIGHT);
    }
    // <<< MT_FILM
    sh.fragmentShader = fs;
  };
  m.customProgramCacheKey = () => 'terrainGround11' + (opt.capture ? '|cap' + opt.capture + '|' + (opt.capDefs || []).join(',') : '') + (mtDefs ? '|' + mtDefs.replace(/#define |\n/g, ' ').trim() : '');
  // >>> MT_MESO
  if (/#define MT_MESO\n/.test(mtDefs)) { let done = false; m.onBeforeRender = () => { if (!done && ctx.registry?.trees?.trees?.length) { mtFillTrees(ctx); done = true; } }; }   // ?mtmeso pages: the trunks arrive after the terrain is built
  // <<< MT_MESO
  // r7 s3 GROUND step 2: live layer textures + the sampling string for parity's per-hit PT ground and contact's mtGroundAt (no copies)
  if (ctx.registry && !opt.capture) {
    const defs = {}; for (const l of mtDefs.split('\n')) { const mm = l.match(/^#define\s+(\w+)\s*(.*)$/); if (mm) defs[mm[1]] = mm[2] || '1'; }
    const mtOn = !!(tex.mt && !tex.mt.error), num = (k, d) => (Number.isFinite(parseFloat(defs[k])) ? parseFloat(defs[k]) : d);
    ctx.registry.terrainLayers = {
      A: tex.arrays.groundA, B: tex.arrays.groundB, AB: tex.arrays.groundAB || null, gabOff: tex.arrays.gabOff ?? null, noise: ctx.noiseTexture,
      texN: (tex.arrays.groundA || tex.arrays.groundAB)?.image?.width ?? 4096,
      layers: { soil: 0, moss: 1, silt: 2, gravel: 3, litter: 4 },
      tiles: { soil: mtOn ? tex.soil.tile : 2.5, moss: num('MT_TM', 1.2), silt: mtOn ? tex.silt.tile : 2.0, gravel: mtOn ? tex.gravel.tile : 1.0, litter: num('MT_TL', null) },
      rot: { soil: 0.83, moss: 2.11, silt: 1.37, gravel: 0.51, litter: 1.93 },
      relief: { soil: num('MT_RS', 0.016), moss: 0.02, silt: num('MT_RU', 0.022), gravel: num('MT_RG', 0.012), litter: num('MT_RL', 0.01) },   // metres, mid height = the mesh
      defines: defs, glsl: MT_LAYER_GLSL,
      meso: MT_MESO_GLSL,   // MT_MESO+ mtMesoHG / mtMesoHeight (GROUND V3; parity reads the numbers through MT_BAKE_H / mtBakeH)
      updateTrees: () => mtFillTrees(ctx),   // MT_MESO+ root ridges: fill the trunk uniforms from ctx.registry.trees (call before a height capture); returns the count
      stats: tex.mt?.hstat?.layers || null,   // MT_FILM+ per layer { hMean, hStd, hStdLod[8], slopeRms } (measured on ?mtfilm pages)
    };
    // GROUND step 3 (contact's junction): the ground at a world point. Nothing is captured or compiled until contact calls capture().
    const KEEP = /^(MT_SOIL|MT_TS|MT_TU|MT_TG|MT_TM|MT_TL|MT_RS|MT_RU|MT_RG|MT_RL|MT_STOCH|MT_WET|MT_GAB|MT_GBO)$/;
    const gaDefs = Object.entries(defs).filter(([k2]) => KEEP.test(k2)).map(([k2, v]) => '#define ' + k2 + ' ' + v + '\n').join('');
    const ab = !!tex.arrays.groundAB, gwt = { value: null }, gwtB = { value: new THREE.Vector4(TILE.minX, TILE.maxZ, 1 / (TILE.maxX - TILE.minX), -1 / (TILE.maxZ - TILE.minZ)) };
    // tNoise r (8 x 8 lattice) + g (16 x 16) as 320 lattice values: the shader interpolates them itself (no sampler on the stones)
    const nz = new Float32Array(320), nd = ctx.noiseTexture?.image?.data, ns = ctx.noiseTexture?.image?.width;
    if (nd && ns === 256) {
      for (let b = 0; b < 8; b++) for (let a = 0; a < 8; a++) nz[b * 8 + a] = nd[(b * 32 * ns + a * 32) * 4] / 255;
      for (let b = 0; b < 16; b++) for (let a = 0; a < 16; a++) nz[64 + b * 16 + a] = nd[(b * 16 * ns + a * 16) * 4 + 1] / 255;
    } else { nz.fill(0.5); console.warn('[matint] mtGroundAt: noise texture is not 256 px, blend factors are flat'); }
    const decl = (ab ? 'uniform highp sampler2DArray tGAB;\n' : 'uniform highp sampler2DArray tGA, tGB;\n') + 'uniform sampler2D tGWT;\nuniform vec4 uGwtB;\nuniform vec4 uGaNz[ 80 ];\n';
    ctx.registry.mtGroundAt = {
      glsl: gaDefs + decl + MT_LAYER_GLSL + MT_GROUND_AT_GLSL, defines: gaDefs,
      uniforms: { ...(ab ? { tGAB: { value: tex.arrays.groundAB } } : { tGA: { value: tex.arrays.groundA }, tGB: { value: tex.arrays.groundB } }), tGWT: gwt, uGwtB: gwtB, uGaNz: { value: nz } },
      capture: () => gwt.value || captureGround(ctx, tex, m, gwt, gwtB.value),
      _variant: (expr, defines = []) => groundVariant(ctx, tex, m, expr, defines),   // review / tests: the terrain shader writing a vec4 expression, e.g. 'vec4( tAlb, tRough )'; defines e.g. ['MT_BAKE_H']
    };
  }
  return m;
}
