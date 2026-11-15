// Bark and leaf materials for the trees module (MeshStandardMaterial + onBeforeCompile patches).
//  - bark: procedural GPU textures, moss on the up/north side, lichen crusts, stemflow streaks, young-bark
//          tint, crown occlusion (voxel cone-traced), wind with per-tree phase, wetness, r3b: wounds / pruning cuts.
//  - leaves (cards): v2 atlas (true-scale clusters) + per-leaf normal/translucency atlas, alpha-to-coverage with
//          coverage-preserving mips, crown-bent normals perturbed per leaf, paler undersides, wet sheen, crown
//          self-occlusion; r3b: translucency through the library's SSS sheet path (mats.upgrade), swap to true leaves.
//  - leaves (true geometry, r3b): ONE InstancedMesh of a 3x4 template grid shaped per instance (blade envelope from the
//          blade atlas, midrib fold, tip curl, cup), billboard twigs / petioles, ground litter; same fragment model.
//  - wind (r3b): hierarchical and gust-driven: a travelling gust front (coherent across trees) drives the trunk sway,
//          then a rigid rotation of each branch about its base (later, faster), then per-leaf flutter (true leaves).
//          All of it lives between #include <begin_vertex> and #include <project_vertex> and reads uTime / uWind, so
//          fx temporal's velocity twins of the prepass materials replay it exactly at the previous frame.
//  - prepass: MeshNormalMaterial twins with the SAME vertex patch (+ leaf alpha test) for the GTAO prepass.
import * as THREE from 'three';
import { applyWind, windVariant } from '../../core/wind.js';
import { RAIN_OCC_GLSL } from '../../core/rainocc.js';

/**
 * Far LOD for leaf cards (same mesh, no extra draw calls): beyond LOD range.x m from the MAIN camera a tree keeps a
 * shrinking fraction f of its cards (down to range.z at range.y m), chosen by a per-card rank (fract(cardC.w)), and the
 * survivors grow by 1/sqrt(f) around their centre (cardC.xyz) so crown coverage stays constant.
 * rank < 0 = never thinned (willow ribbons, background groves). Applied identically in the beauty, shadow and
 * prepass programs; uTreeCam is the main camera (shadow / reflection passes see the same LOD).
 * r3b SWAP: cards with cardC.w >= 1 have true leaf geometry; within uSwap.x..uSwap.y m (per-card threshold by rank,
 * +-uSwap.z m ramp) the card collapses and its true leaves grow (exact complement, also in the shadow pass).
 * Litter (cardC.w >= 2) uses a longer range (x1.6 .. x1.8).
 */
export const LOD = {
  uTreeCam: { value: new THREE.Vector3(0, 30, 30) }, uLodRange: { value: new THREE.Vector3(25, 55, 0.42) },
  uSwap: { value: new THREE.Vector3(7, 13, 0.4) },
  // r5 hero crowns (cardC.w 3..4): the maples of the default views and crowns in front of the POI eyes swap much later
  uSwapHero: { value: new THREE.Vector2(13, 19) },
};
const LOD_GLSL = `
if ( cardC.w >= 0.0 ) {
  float _rk = fract( cardC.w );
  vec3 _tb = ( modelMatrix * vec4( treeBase, 1.0 ) ).xyz;
  float _f = mix( 1.0, uLodRange.z, smoothstep( uLodRange.x, uLodRange.y, distance( uTreeCam, _tb ) ) );
  float _s = inversesqrt( _f ) * ( 1.0 - smoothstep( _f - 0.08, _f, _rk ) );
  if ( cardC.w >= 1.0 ) {
    float _hero = step( 3.0, cardC.w ), _core = step( 4.0, cardC.w );
    float _ds = mix( mix( uSwap.x, uSwapHero.x, _hero ), mix( uSwap.y, uSwapHero.y, _hero ), _rk );
    // r5: pine cushion cards (cardC.w 4..5) keep a shrunken dark core under their needle tufts (dense pads, not sparse brushes)
    _s *= mix( 0.55 * _core, 1.0, smoothstep( _ds - uSwap.z, _ds + uSwap.z, distance( uTreeCam, ( modelMatrix * vec4( cardC.xyz, 1.0 ) ).xyz ) ) );
  }
  transformed = cardC.xyz + ( transformed - cardC.xyz ) * _s;
}`;

// ---------------------------------------------------------------------------------- hierarchical wind (r3b)
// windBr attribute: xyz = branch pivot (object space), w = floor(branch length cm) + phase (0..0.99); w < 0 = no branch term.
// uTreeWind: x branch angle (rad at wind strength 1), y branch angular frequency, z card flutter scale, w leaf flutter angle.
export const TREE_WIND_GLSL = `
uniform vec4 uTreeWind;
float treeGust( vec3 base ) {   // travelling gust front: moves downwind (~4.5 m/s), so neighbouring trees answer in turn
  vec2 wd = uWind.xy / max( length( uWind.xy ), 1e-3 );
  float al = dot( base.xz, wd ), ac = dot( base.xz, vec2( - wd.y, wd.x ) );
  float gx = al * 0.08 - uTime * 0.36 + sin( ac * 0.11 ) * 0.9;
  float g = 0.5 + 0.32 * sin( gx ) + 0.18 * sin( gx * 2.31 + 1.7 );
  return mix( 0.3, 1.0, g ) * ( 0.6 + 0.4 * uWind.w );
}
vec3 treeWind( vec3 wp, vec3 base, float w, vec4 br, vec3 objPos ) {
  // one trunk tempo for every class (bark, cards and true leaves of a tree must move together), varied per tree
  float t = uTime * 0.62 * ( 0.85 + 0.3 * fract( sin( dot( base.xz, vec2( 12.9898, 78.233 ) ) ) * 43758.5453 ) );
  vec2 wd = uWind.xy / max( length( uWind.xy ), 1e-3 );
  float S = uWind.z;
  float gust = treeGust( base );
  float ph = dot( base.xz, vec2( 0.13, 0.17 ) );
  // 1. trunk: downwind lean that follows the gust + the tree's own slow sway, a little cross-wind circling
  float sway = 0.45 * gust + ( sin( t * 0.9 + ph ) * 0.6 + sin( t * 1.7 + ph * 1.9 ) * 0.25 ) * gust;
  vec3 off = vec3( wd.x, 0.0, wd.y ) * sway * S * uWindParams.y * w;
  off += vec3( - wd.y, 0.0, wd.x ) * sin( t * 0.63 + ph * 2.3 ) * 0.18 * gust * S * uWindParams.y * w;
  // 2. branch: rigid rotation about its base, nodding along the wind + a small twist (faster than the trunk)
  if ( br.w >= 0.0 ) {
    vec3 d = wp - br.xyz;
    float bl = floor( br.w ) * 0.01, bph = fract( br.w ) * 6.2831;
    float stiff = 1.0 / ( 1.0 + 0.7 * bl );
    float bt = uTime * uTreeWind.y * ( 0.85 + 0.3 * fract( br.w * 7.13 ) );
    float a = uTreeWind.x * stiff * S * gust * ( 0.35 * gust + sin( bt + bph ) + 0.35 * sin( bt * 2.3 + bph * 1.7 ) );
    vec3 k = vec3( wd.y, 0.0, - wd.x );
    float ca = cos( a ), sa = sin( a );
    off += d * ( ca - 1.0 ) + cross( k, d ) * sa + k * dot( k, d ) * ( 1.0 - ca );
    float b = 0.5 * uTreeWind.x * stiff * S * gust * sin( bt * 0.77 + bph * 2.1 );
    off += cross( vec3( 0.0, 1.0, 0.0 ), d ) * b;
  }
  // 3. card flutter (positional, tiny; true leaves rotate about their petiole instead)
  float fl = sin( t * 6.3 + objPos.x * 7.0 + objPos.z * 5.0 + ph * 3.0 ) * cos( t * 4.1 + objPos.y * 6.0 );
  off += vec3( fl, fl * 0.6, - fl * 0.8 ) * uWindParams.z * uTreeWind.z * w * S * ( 0.4 + 0.6 * gust );
  off.y -= length( off.xz ) * 0.15;
  return off;
}`;
const TREE_WIND_U = () => ({ value: new THREE.Vector4(0.065, 3.1, 1.0, 0.22) });

function insertBeforeMain(src, code) { const i = src.lastIndexOf('void main()'); return i < 0 ? src : src.slice(0, i) + code + '\n' + src.slice(i); }

// Per-tree phase from an attribute (several trees share one merged mesh), hierarchical wind, optional far LOD (cards).
function patchTreeBase(shader, lod = false, windU = null) {
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', '#include <common>\nattribute vec3 treeBase;\nattribute vec4 windBr;' + (lod ? '\nattribute vec4 cardC;\nuniform vec3 uTreeCam;\nuniform vec3 uLodRange;\nuniform vec3 uSwap;\nuniform vec2 uSwapHero;' : ''))
    .replace('_base = ( modelMatrix * vec4( 0.0, 0.0, 0.0, 1.0 ) ).xyz;', '_base = ( modelMatrix * vec4( treeBase, 1.0 ) ).xyz;');
  if (windU && shader.vertexShader.includes('vec3 _off = windOffset( transformed, _base );')) {
    shader.uniforms.uTreeWind = windU;
    shader.vertexShader = insertBeforeMain(shader.vertexShader.replace('vec3 _off = windOffset( transformed, _base );',
      'vec3 _off = treeWind( ( modelMatrix * vec4( transformed, 1.0 ) ).xyz, _base, windWeight, windBr, transformed );'), TREE_WIND_GLSL);
  }
  if (lod) {
    shader.uniforms.uTreeCam = LOD.uTreeCam; shader.uniforms.uLodRange = LOD.uLodRange; shader.uniforms.uSwap = LOD.uSwap; shader.uniforms.uSwapHero = LOD.uSwapHero;
    // after begin_vertex, BEFORE the wind block (core wind.js wraps begin_vertex), so the sway is not scaled
    shader.vertexShader = shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>' + LOD_GLSL);
  }
}
function chainTreeBase(material, lod = false) {
  const windU = material.userData.treeWindU || (material.userData.treeWindU = TREE_WIND_U());
  const wrap = (m, tag) => {
    const prev = m.onBeforeCompile; const prevKey = m.customProgramCacheKey?.bind(m);
    m.onBeforeCompile = (s, r) => { prev?.call(m, s, r); patchTreeBase(s, lod, windU); };
    m.customProgramCacheKey = () => (prevKey ? prevKey() : '') + '|treebase2' + tag + (lod ? 'L' : '');
  };
  wrap(material, 'M');
  if (material.userData.windDepth) wrap(material.userData.windDepth, 'D');
  if (material.userData.windDistance) wrap(material.userData.windDistance, 'S');
  material.userData.treeLod = lod;
}

// ---------------------------------------------------------------------------------- true leaves (r6): vertex code
// r6: EVERY garden leaf is its own instance (no leaf cards inside the walls). g7: the instance records (64 B) live in an
// RGBA32UI array texture (uTLdata); five paged meshes draw per-frame page lists (attribute tlPage, divisor 64) and each
// vertex fetches its record into the globals iP, iQ, iBr, iA, iS, iB, iC, iD (= the r6 fields tlP .. tlD below).
//  tlP  f32   origin xyz (object = world: the trees root is the identity), L = leaf length / twig length (m)
//  tlQ  sn16  rotation (quaternion) of the leaf frame: x across, y blade axis (twig axis), z top-side normal
//  tlBr f32   wind branch pivot xyz + floor(len cm) + phase (w < 0: no branch term)
//  tlA  u8n   blades: fold / 1.2, (curl + 0.1) / 0.6, cup, (twist + 1) / 2;  twigs: w0, w1 (x 12 mm), bud, -
//  tlS  u8n   blade half widths / L / 1.5 at v = 0, 1/3, 2/3, 1 (envelope of the alpha silhouette)
//  tlB  u8    kind * 64 + petiole (0..63 -> 0..0.45 L) | cell * 2 + mirror | rank (0..255) | -
//             kind 0 leaf on a tree, 1 twig, 2 litter (fallen leaf), 3 rain drop at the leaf tip (own meshes)
//  tlC  u8n   tint rgb / 3, crown occlusion (leafAO)
//  tlD  u8    leaf-param index (uTLprm), tree index (uTLtree), wind weight x 100, -
//  tlPM       1 = photo-mode proxy vertex (position / normal / uv already final; missing on the live meshes -> 0)
// Template (position.z = code): 0 band-0 blade grid 5 x 4 (u -1..1 step 0.5, v 0..1 step 1/3), 3 its petiole rows,
// 1 band-1 grid 3 x 4, 2 band-2 quad. Every chunk draws three meshes (one per template) over the SAME instance buffers;
// each leaf is drawn by exactly one of them (its distance band), the others collapse it (early out).
// GEOMETRIC LOD (distance d to the main camera, per leaf, continuous):
//  band 0 (d < B0): full blade (fold, curl, cup, twist, rolled margins, petiole); over B0 - m0 .. B0 the u = +-0.5 columns
//          move onto the straight lines of the 3-column surface and the petiole thins out -> at B0 the 5 x 4 blade IS the
//          3 x 4 blade: the switch is invisible (no cross-fade, no double layer).
//  band 1 (B0 <= d < B1): 3 x 4 blade; fold / curl / cup / twist flatten over B1 - m1 .. B1 -> a flat leaf polygon that lies
//          inside the band-2 quad with the same uv mapping: the alpha-tested silhouette is identical at the switch.
//  band 2 (d >= B1): flat leaf-shaped quad (the blade atlas alpha cuts the silhouette).
//  sub-pixel thinning: projected leaf length px = L / (d * uTLlod.z); keep fraction f = clamp((px / P0)^2, fMin, 1);
//          a leaf of rank r survives while r < f (shrinking continuously over f .. f + 0.05), survivors grow by
//          1 / sqrt(f) (constant crown coverage). Stable per leaf (rank), no dither, no per-frame noise.
//  twigs: fade with their projected width (0.25 .. 0.6 px), gone before band 2.
const TL_PARS = `
attribute vec4 tlB; attribute vec4 tlC; attribute vec4 tlD; attribute float tlPM;   // photo proxy vertices (tlPM = 1, trees/pm_proxy.js)
attribute float tlPage;   // r6 g7: page of the paged instance draw (divisor 64)
uniform highp usampler2DArray uTLdata;   // r6 g7: instance records (16 u32 words = 4 texels each, 2^18 per layer)
vec4 iP, iQ, iBr, iA, iS, iB, iC, iD;   // the instance record (or the proxy vertex attributes)
ivec3 tlTexel;
uniform vec3 uTreeCam; uniform vec4 uTLlod; uniform vec4 uTLlod2; uniform vec4 uTLlod3; uniform vec4 uTwigUV; uniform float uDropR; uniform float uTLWet;
uniform float uTLneedle; uniform vec4 uTLcell[ 80 ]; uniform vec4 uTLtree[ 256 ]; uniform vec4 uTLcrown[ 256 ]; uniform vec4 uTLprm[ 24 ]; uniform vec3 uSunDir;
varying vec4 vTL;
varying vec2 vTLuv;
mat3 tlM; float tlKind, tlPet, tlBand, tlDist, tlSw, tlFlat, tlMorph, tlHWmax; bool tlPetV;
`;
const TL_FUNCS = `
vec4 tlU8( uint u ) { return vec4( float( u & 255u ), float( ( u >> 8u ) & 255u ), float( ( u >> 16u ) & 255u ), float( u >> 24u ) ); }
float tlS16( uint u ) { float s = float( u & 65535u ); return ( s >= 32768.0 ? s - 65536.0 : s ) / 32767.0; }
void tlFetchA() {   // r6 g7: record words 0-7 (origin + length, kind / cell / rank, bend or twig widths, half widths, tint + AO)
  iQ = vec4( 0.0, 0.0, 0.0, 1.0 ); iBr = vec4( 0.0, 0.0, 0.0, - 1.0 ); iD = vec4( 0.0 );
  if ( tlPM > 0.5 ) { iP = vec4( position, 1.0 ); iA = vec4( 0.0 ); iS = vec4( 0.0 ); iB = tlB; iC = tlC; iD = tlD; return; }
  int ii = int( tlPage + 0.5 ) * 64 + ( gl_InstanceID & 63 );
  tlTexel = ivec3( ( ii & 1023 ) << 2, ( ii >> 10 ) & 255, ii >> 18 );
  uvec4 t0 = texelFetch( uTLdata, tlTexel, 0 ), t1 = texelFetch( uTLdata, tlTexel + ivec3( 1, 0, 0 ), 0 );
  iP = uintBitsToFloat( t0 );
  iB = tlU8( t1.x ); iA = tlU8( t1.y ) / 255.0; iS = tlU8( t1.z ) / 255.0; iC = tlU8( t1.w ) / 255.0;
}
void tlFetchB() {   // words 8-15 (rotation, param / tree / wind weight, wind pivot): drawn instances only
  if ( tlPM > 0.5 ) return;
  uvec4 t2 = texelFetch( uTLdata, tlTexel + ivec3( 2, 0, 0 ), 0 ), t3 = texelFetch( uTLdata, tlTexel + ivec3( 3, 0, 0 ), 0 );
  iQ = vec4( tlS16( t2.x ), tlS16( t2.x >> 16u ), tlS16( t2.y ), tlS16( t2.y >> 16u ) );
  iD = tlU8( t2.z );
  iBr = uintBitsToFloat( t3 );
}
float tlHW( float v ) { vec4 s = iS * 1.5; return v < 0.33333 ? mix( s.x, s.y, v * 3.0 ) : ( v < 0.66667 ? mix( s.y, s.z, v * 3.0 - 1.0 ) : mix( s.z, s.w, v * 3.0 - 2.0 ) ); }
float tlHash() { return fract( sin( dot( iP.xyz, vec3( 7.13, 157.1, 113.7 ) ) ) * 43758.5453 ); }
float tlScale() {   // r6: per-leaf LOD scale (0 = not drawn by this template), BEFORE any shaping work
  if ( tlKind > 2.5 ) return 1.0 - smoothstep( uTLlod2.z - 1.0, uTLlod2.z, tlDist );   // drops: near only
  // r6: SECONDARY passes (shadow maps, planar reflections, GI probes: their camera is not the main camera) draw every leaf
  // with the band-2 template only (flat leaf-shaped quads, thinned harder); the band-0/1 meshes draw nothing there (and do
  // not cast shadows at all). Main view, prepass and TAA velocity share the main camera: full geometric LOD.
  bool sec = uTLlod3.z > 0.5 && distance( cameraPosition, uTreeCam ) > 0.5;
  float myBand = sec ? 2.0 : ( tlDist < uTLlod.x ? 0.0 : ( tlDist < uTLlod.y ? 1.0 : 2.0 ) );
  if ( abs( myBand - tlBand ) > 0.5 ) return 0.0;
  float pxK = max( tlDist, 0.05 ) * uTLlod.z;   // metres per pixel at the leaf
  if ( tlKind > 0.5 && tlKind < 1.5 ) {   // twig: fades with its projected width, gone before band 2
    float wpx = max( iA.x, iA.y ) * 0.012 / pxK;
    return smoothstep( 0.25, 0.6, wpx ) * ( 1.0 - smoothstep( uTLlod.y - 3.0, uTLlod.y - 0.5, tlDist ) );
  }
  float px = iP.w / pxK;
  float p0 = sec ? uTLlod.w * uTLlod3.x : uTLlod.w;   // secondary passes thin out earlier (fewer, larger leaves: same crown)
  float f = clamp( px * px / ( p0 * p0 ), sec ? uTLlod3.y : uTLlod2.w, 1.0 );
  // fix1: background-grove sprigs (tlB.w bit 1) beyond ~40 m: fewer, larger (crown area kept; same rule in pm_proxy.js)
  if ( mod( floor( iB.w * 0.5 + 0.001 ), 2.0 ) > 0.5 ) f = min( f, sec ? 0.3 : clamp( 1600.0 / max( tlDist * tlDist, 1.0 ), 0.3, 1.0 ) );   // reflections / probes: 30 %
  float rk = ( iB.z + 0.5 ) / 256.0;
  return f < 0.999 ? inversesqrt( f ) * ( 1.0 - smoothstep( f, f + 0.05, rk ) ) : 1.0;
}
void tlInit() {
  tlFetchA();
  tlKind = floor( iB.x / 64.0 + 0.001 ); tlPet = ( iB.x - tlKind * 64.0 ) / 63.0 * 0.45;
  tlM = mat3( 1.0 ); tlFlat = 0.0; tlMorph = 0.0; tlHWmax = 0.0;
  if ( tlPM > 0.5 ) { tlSw = 1.0; tlBand = 0.0; tlPetV = false; tlDist = 0.0; return; }
  tlPetV = position.z > 2.5; tlBand = tlPetV ? 0.0 : position.z;
  tlDist = distance( uTreeCam, ( modelMatrix * vec4( iP.xyz, 1.0 ) ).xyz );
  tlSw = tlScale();
  if ( tlSw <= 0.0 ) return;   // r6: collapsed (other band / thinned): no frame, no shaping
  tlFetchB();
  vec4 q = normalize( iQ );
  float x2 = q.x + q.x, y2 = q.y + q.y, z2 = q.z + q.z;
  float xx = q.x * x2, xy = q.x * y2, xz = q.x * z2, yy = q.y * y2, yz = q.y * z2, zz = q.z * z2, wx = q.w * x2, wy = q.w * y2, wz = q.w * z2;
  tlM = mat3( 1.0 - ( yy + zz ), xy + wz, xz - wy,  xy - wz, 1.0 - ( xx + zz ), yz + wx,  xz + wy, yz - wx, 1.0 - ( xx + yy ) );
  tlFlat = smoothstep( uTLlod.y - uTLlod2.y, uTLlod.y, tlDist );
  tlMorph = smoothstep( uTLlod.x - uTLlod2.x, uTLlod.x, tlDist );
  tlHWmax = max( max( iS.x, iS.y ), max( iS.z, iS.w ) ) * 1.5;
}
vec3 tlBlade( float u, float v ) {   // leaf space (units of L): midrib fold (edges up), tip curl (down), cup, twist, rolled margins
  float k = 1.0 - tlFlat;
  float hw = tlHW( v ), x = u * hw;
  float fold = iA.x * 1.2 * k, curl = ( iA.y * 0.6 - 0.1 ) * k, cup = iA.z * k, tw = ( iA.w * 2.0 - 1.0 ) * k;
  float z = fold * abs( x ) - curl * v * v + cup * hw * ( 1.0 - u * u );
  z += tw * x * v;
  z -= cup * 0.6 * hw * u * u * u * u;
  return vec3( x, v, z );
}
vec3 tlLeafPos( float u, float v ) {   // band-aware shape: band 0 morphs its u = +-0.5 columns onto the 3-column surface
  vec3 p = tlBlade( u, v );
  if ( tlBand < 0.5 && abs( abs( u ) - 0.5 ) < 0.01 ) p = mix( p, 0.5 * ( tlBlade( sign( u ), v ) + tlBlade( 0.0, v ) ), tlMorph );
  return p;
}
vec2 tlAngles() {   // flutter: roll about the midrib, nod about the base; gust^2-weighted, per-leaf phase
  float ph = fract( sin( dot( iP.xyz, vec3( 12.9898, 78.233, 37.719 ) ) ) * 43758.5453 ) * 6.2831;
  float g = treeGust( uTLtree[ int( iD.y + 0.5 ) ].xyz );
  float amp = uTreeWind.w * uWind.z * g * g * ( 0.5 + 0.5 * clamp( iD.z * 0.01, 0.0, 1.2 ) );
  float r = amp * ( sin( uTime * 7.3 + ph ) * 0.7 + sin( uTime * 11.9 + ph * 2.7 ) * 0.3 );
  float q = amp * 0.55 * sin( uTime * 5.1 + ph * 1.3 );
  return vec2( r, q );
}
vec3 tlRot( vec3 p, vec2 a ) {
  float cr = cos( a.x ), sr = sin( a.x ); p = vec3( p.x * cr - p.z * sr, p.y, p.x * sr + p.z * cr );
  float cq = cos( a.y ), sq = sin( a.y ); return vec3( p.x, p.y * cq - p.z * sq, p.y * sq + p.z * cq );
}
float tlTwigHW( float v ) {   // twig half width (m) along the segment; a bud swells and rounds off the last segment
  float w0 = iA.x * 0.006, w1 = iA.y * 0.006;
  if ( iA.z > 0.5 ) return v < 0.5 ? mix( w0, mix( w0, w1, 0.5 ), v * 2.0 ) : ( v < 0.83 ? mix( mix( w0, w1, 0.5 ), w1 * 1.25, ( v - 0.5 ) / 0.33 ) : mix( w1 * 1.25, w1 * 0.3, ( v - 0.83 ) / 0.17 ) );
  return mix( w0, w1, v );
}
`;
const TL_UV = `
{
  tlInit();
  float _u = position.x, _v = position.y;
  vec4 _c = uTLcell[ int( iB.y * 0.5 ) ]; float _mir = mod( iB.y, 2.0 ) > 0.5 ? - 1.0 : 1.0;
  if ( tlPM > 0.5 ) vTLuv = uv;
  else if ( tlKind > 2.5 ) vTLuv = vec2( _c.x, _c.y - 0.5 * _c.w );   // drops: an opaque texel (prepass alpha test)
  else if ( tlKind > 0.5 && tlKind < 1.5 ) vTLuv = vec2( uTwigUV.x + _u * uTwigUV.z, uTwigUV.y - clamp( _v, 0.0, 1.0 ) * uTwigUV.w );
  else if ( tlPetV ) vTLuv = vec2( _c.x + _u * _c.z * 0.004 * _mir, _c.y - ( 0.04 + 0.02 * ( _v + 1.0 ) ) * _c.w );   // petiole: its own midrib base
  else vTLuv = vec2( _c.x + _u * ( tlBand > 1.5 ? tlHWmax : tlHW( _v ) ) * _c.z * _mir, _c.y - _v * _c.w );
  #ifdef USE_MAP
    vMapUv = vTLuv;
  #endif
}`;
const TL_NORMAL = `
vec3 objectNormal = vec3( 0.0, 0.0, 1.0 );
if ( tlSw > 0.0 ) {
  float _u = position.x, _v = position.y;
  if ( tlPM > 0.5 ) objectNormal = normal;
  else if ( tlKind > 2.5 ) objectNormal = normalize( vec3( normal.x, normal.y / 1.35, normal.z ) );   // drop: world-aligned ellipsoid
  else if ( tlKind > 0.5 && tlKind < 1.5 ) {
    if ( tlBand < 0.5 ) { float _a = - ( _u + 1.0 ) * 3.14159265; objectNormal = tlM * vec3( cos( _a ), 0.0, sin( _a ) ); }   // 4-sided tube
    else { vec3 _ax = tlM[ 1 ], _o = iP.xyz; vec3 _vd = normalize( cameraPosition - _o ); objectNormal = normalize( _vd - _ax * dot( _vd, _ax ) + 1e-4 ); }
  } else {
    vec3 _n = vec3( 0.0, 0.0, 1.0 );
    if ( tlBand < 1.5 ) {
      float _vb = clamp( _v, 0.0, 1.0 );
      vec3 _a = tlBlade( min( _u + 0.08, 1.0 ), _vb ) - tlBlade( max( _u - 0.08, - 1.0 ), _vb );
      vec3 _b = tlBlade( _u, min( _vb + 0.08, 1.0 ) ) - tlBlade( _u, max( _vb - 0.08, 0.0 ) );
      _n = normalize( cross( _a, _b ) );
    }
    if ( tlKind < 0.5 ) _n = tlRot( _n, tlAngles() );
    objectNormal = tlM * _n;
    if ( uTLneedle > 0.5 && tlKind < 0.5 && mod( iB.w, 2.0 ) > 0.5 ) {
      // fix1 (I8): pad foliage (pine needle fans, podocarpus spirals) stands radially round its shoots, so most blades are
      // edge-on to the sky and the two-sided flip turned half of them down: pads read as black velvet from above. The
      // shading normal of a needle blade leans toward the pad's sky side (out of the crown, mostly up) and is NOT
      // flipped per face (fragment: vTL.x = -1), like the lit hemisphere of a needle cylinder.
      vec4 _cr = uTLcrown[ int( iD.y + 0.5 ) ];
      vec3 _o = iP.xyz - _cr.xyz; _o.y = max( _o.y, 0.0 ) * 0.5;
      vec3 _up = normalize( normalize( _o + vec3( 0.0, 1e-3, 0.0 ) ) * 0.45 + vec3( 0.0, 1.0, 0.0 ) );
      vec3 _ng = objectNormal * ( dot( objectNormal, _up ) < 0.0 ? - 1.0 : 1.0 );
      objectNormal = normalize( mix( _ng, _up, 0.62 ) );
    }
  }
}
#ifdef USE_TANGENT
  vec3 objectTangent = vec3( tangent.xyz );
#endif`;
const TL_SHAPE = `
{
  float _u = position.x, _v = position.y;
  vTL = vec4( tlKind < 0.5 && mod( iB.w, 2.0 ) > 0.5 ? ( uTLneedle > 0.5 ? - 1.0 : - 2.0 ) : tlKind, tlBand, tlPetV ? - 1.0 : _v, tlSw );   // fix1: x = -1 / -2 pad needles with / without the sky-bent (unflipped) normal
  if ( tlPM > 0.5 ) {
    transformed = position;
  } else if ( tlSw <= 0.0 ) {
    transformed = vec3( 0.0 );
  } else if ( tlKind > 2.5 ) {   // rain drop hanging under the tip of its leaf (follows the flutter, branch and trunk sway)
    vec3 _tip = iP.xyz + tlM * ( tlRot( tlBlade( 0.0, 0.985 ), tlAngles() ) * iP.w );
    float _r = uDropR * ( 0.7 + 0.6 * fract( iB.z * 0.1371 ) ) * smoothstep( 0.25, 0.7, uTLWet ) * tlSw;
    transformed = _tip + vec3( position.x, position.y * 1.35 - 0.75, position.z ) * _r;
  } else if ( tlKind > 0.5 && tlKind < 1.5 ) {   // twig: tube (band 0) / camera-facing ribbon (band 1)
    float _hw = tlTwigHW( clamp( _v, 0.0, 1.0 ) ) * tlSw;
    vec3 _ax = tlM[ 1 ];
    if ( tlBand < 0.5 ) {
      // r6 h8: the angle runs CLOCKWISE about the axis so the template's CCW (u, v) winding faces OUT of the tube; with
      // +angle the outer wall was back-facing and the double-sided material flipped its normals inward (black twigs)
      float _a = - ( _u + 1.0 ) * 3.14159265;
      transformed = iP.xyz + _ax * ( clamp( _v, 0.0, 1.0 ) * iP.w ) + tlM[ 0 ] * ( cos( _a ) * _hw ) + tlM[ 2 ] * ( sin( _a ) * _hw );
      if ( tlPetV ) transformed = iP.xyz;
    } else {
      vec3 _acr = cross( _ax, cameraPosition - iP.xyz );
      _acr = dot( _acr, _acr ) > 1e-12 ? normalize( _acr ) : tlM[ 0 ];
      transformed = iP.xyz + _ax * ( _v * iP.w ) + _acr * ( _u * _hw );
    }
  } else {
    vec3 _lp;
    if ( tlBand > 1.5 ) _lp = vec3( _u * tlHWmax, _v, 0.0 );
    else if ( tlPetV ) _lp = vec3( _u * 0.0009 / max( iP.w, 1e-3 ) * ( 1.0 - tlMorph ), _v < - 0.5 ? - tlPet : - 1e-4, 0.0 );
    else _lp = tlLeafPos( _u, _v );
    if ( tlKind < 0.5 ) _lp = tlRot( _lp, tlAngles() );
    transformed = iP.xyz + tlM * ( _lp * ( iP.w * tlSw ) );
  }
}`;
// vertex colour / crown occlusion / leaf params from the packed attributes; r6 (a5-art#3): crowns ~30 % darker on the side
// away from the key light (sun direction lifted toward the zenith: the overcast sky dome), leaves deep inside stay lit a little
const TL_COLOR = `
#if defined( USE_COLOR )
  vColor = vec4( iC.rgb * 3.0, 1.0 );   // TINT_K
#endif
vLeafAO = iC.w; vLeafParam = vec4( 0.5 );
if ( tlSw > 0.0 ) {
  vec4 _cr = uTLcrown[ int( iD.y + 0.5 ) ];
  vec3 _o = ( tlPM > 0.5 ? position : iP.xyz ) - _cr.xyz; float _ol = length( _o );
  vec3 _key = normalize( vec3( uSunDir.x, max( uSunDir.y, 0.0 ) + 0.7, uSunDir.z ) );
  float _side = _ol > 1e-3 ? dot( _o / _ol, _key ) : 0.0;
  float _shade = smoothstep( 0.2, - 0.6, _side ) * smoothstep( 0.15, 0.6, _ol / max( _cr.w, 0.3 ) );
  vLeafAO = iC.w * ( 1.0 - 0.3 * _shade * ( tlKind > 1.5 ? 0.0 : 1.0 ) * ( mod( iB.w, 2.0 ) > 0.5 ? 0.4 : 1.0 ) );   // fix1: pads are their own small crowns (less whole-tree side shade)
  vLeafParam = uTLprm[ int( iD.x + 0.5 ) ];
}`;
/** patch a (beauty / depth / distance / normal) shader for the true-leaf meshes */
export const TL_U = {
  uTwigUV: { value: new THREE.Vector4(0, 0, 0, 0) }, uDropR: { value: 0.0023 }, uTLWet: { value: 0 },
  uTLneedle: { value: 0 },   // fix1: pad-needle sky-bent normals (?treeNeedle=1; measured DARKER under the rain sky: horizon fog is brighter than the zenith)
  // x = band-0 end B0 (m), y = band-1 end B1 (m), z = metres per pixel per metre of distance (2 tan(fov/2) / height px), w = P0 (px)
  uTLlod: { value: new THREE.Vector4(6, 16, 0.00065, 2.0) },   // r6 h8: bands 7 / 20 -> 6 / 16 m (perf: the 3x4 blade at 16-20 m was 5-6 px)
  // x = band-0 morph width (m), y = band-1 flatten width (m), z = drop range (m), w = minimum keep fraction
  uTLlod2: { value: new THREE.Vector4(1.5, 4, 6, 0.1) },
  // secondary passes (shadow / reflection / probes): x = P0 multiplier, y = minimum keep fraction, z = 1: on (0 = r6a
  // behaviour, every band mesh casts with its own template; A/B only)
  uTLlod3: { value: new THREE.Vector4(2.5, 0.06, 1, 0) },
  uTLcell: { value: Array.from({ length: 80 }, () => new THREE.Vector4(0, 0, 0, 0)) },
  uTLtree: { value: Array.from({ length: 256 }, () => new THREE.Vector4(0, -100, 0, 0)) },   // fix1: 64 -> 256 (garden + background groves)
  uTLcrown: { value: Array.from({ length: 256 }, () => new THREE.Vector4(0, -100, 0, 1)) },
  uTLprm: { value: Array.from({ length: 24 }, () => new THREE.Vector4(0.5, 0.15, 0.55, 1)) },
  uSunDir: { value: new THREE.Vector3(0, 1, 0) },
  uTLdata: { value: null },   // r6 g7: the instance data texture (leaves3d.js makeTLDataTexture)
};
function patchTrueLeaf(shader, windU, shadow = false) {
  shader.uniforms.uTreeCam = LOD.uTreeCam; shader.uniforms.uTreeWind = windU;
  for (const k of Object.keys(TL_U)) shader.uniforms[k] = TL_U[k];
  let vs = shader.vertexShader;
  vs = vs.replace('#include <common>', '#include <common>\n' + (shadow ? '#define TL_SHADOW\n' : '') + TL_PARS)
    .replace('_base = ( modelMatrix * vec4( 0.0, 0.0, 0.0, 1.0 ) ).xyz;', '_base = ( modelMatrix * vec4( uTLtree[ int( iD.y + 0.5 ) ].xyz, 1.0 ) ).xyz;')
    .replace('vec3 _off = windOffset( transformed, _base );',
      'vec3 _off = ( tlSw > 0.0 && tlPM < 0.5 ) ? treeWind( ( modelMatrix * vec4( transformed, 1.0 ) ).xyz, _base, iD.z * 0.01, iBr, vec3( 0.0 ) ) : vec3( 0.0 );')
    .replace('_off = ( inverse( mat3( modelMatrix ) ) * _off );', '')
    .replace('#include <uv_vertex>', TL_UV)
    .replace('#include <begin_vertex>', '#include <begin_vertex>' + TL_SHAPE);
  if (vs.includes('vLeafAO = leafAO; vLeafParam = leafParam;')) vs = vs.replace('vLeafAO = leafAO; vLeafParam = leafParam;', TL_COLOR).replace('#include <color_vertex>', '');
  if (vs.includes('#include <beginnormal_vertex>')) vs = vs.replace('#include <beginnormal_vertex>', TL_NORMAL);
  shader.vertexShader = insertBeforeMain(vs, TREE_WIND_GLSL + TL_FUNCS);
  // depth / distance casters: clamped-mip alpha (the beauty material has its own TL_MAP_FRAGMENT)
  if (!shader.fragmentShader.includes('TREE_TL') && !shader.fragmentShader.includes('leafLod')) shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>', TL_MAP_FRAGMENT_DEPTH);
}
function chainTrueLeaf(material) {
  const windU = material.userData.treeWindU || (material.userData.treeWindU = TREE_WIND_U());
  const wrap = (m, tag) => {
    const prev = m.onBeforeCompile; const prevKey = m.customProgramCacheKey?.bind(m);
    m.onBeforeCompile = (s, r) => { prev?.call(m, s, r); patchTrueLeaf(s, windU, tag !== 'M'); };
    m.customProgramCacheKey = () => (prevKey ? prevKey() : '') + '|trueleaf5' + tag;
  };
  wrap(material, 'M');
  if (material.userData.windDepth) wrap(material.userData.windDepth, 'D');
  if (material.userData.windDistance) wrap(material.userData.windDistance, 'S');
  material.userData.trueLeaf = true;
}

/** AO-prepass twin: MeshNormalMaterial with the same wind + per-tree phase (+ atlas alpha test for leaves). */
export function makePrepass(ctx, mat, leafAtlas = null) {
  const v = windVariant(mat, ctx, THREE.MeshNormalMaterial, { side: mat.side });
  if (!v) return null;
  const prev = v.onBeforeCompile;
  const tl = !!mat.userData.trueLeaf;
  v.onBeforeCompile = (s, r) => {
    prev.call(v, s, r);
    if (tl) {
      patchTrueLeaf(s, mat.userData.treeWindU);
      s.uniforms.uLeafMap = { value: leafAtlas };
      // true leaves: real geometry, two-sided normals (three flips them per face): alpha test only
      s.fragmentShader = s.fragmentShader
        .replace('#include <uv_pars_fragment>', '#include <uv_pars_fragment>\nuniform sampler2D uLeafMap;\nvarying vec2 vTLuv;\nvarying vec4 vTL;')
        .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
if ( vTL.w < 0.002 ) discard;
{ vec2 _dx = dFdx( vTLuv ), _dy = dFdy( vTLuv ); vec2 _A = vec2( 2048.0, 2560.0 );
  float _l = 0.5 * log2( max( max( dot( _dx * _A, _dx * _A ), dot( _dy * _A, _dy * _A ) ), 1e-8 ) ), _k = exp2( min( 0.0, ${TL_MAX_LOD.toFixed(1)} - _l ) );
  if ( textureGrad( uLeafMap, vTLuv, _dx * _k, _dy * _k ).a < 0.5 ) discard; }`);
      return;
    }
    patchTreeBase(s, !!mat.userData.treeLod, mat.userData.treeWindU);
    if (leafAtlas) {
      s.uniforms.uLeafMap = { value: leafAtlas };
      s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec2 vLeafUv;\nvarying vec3 vLeafView;')
        .replace('#include <uv_vertex>', '#include <uv_vertex>\nvLeafUv = uv;')
        .replace('#include <project_vertex>', '#include <project_vertex>\nvLeafView = mvPosition.xyz;');
      // same edge-on fade as the beauty pass
      s.fragmentShader = s.fragmentShader
        .replace('#include <uv_pars_fragment>', '#include <uv_pars_fragment>\nuniform sampler2D uLeafMap;\nvarying vec2 vLeafUv;\nvarying vec3 vLeafView;')
        .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
float ed = abs( dot( normalize( cross( dFdx( vLeafView ), dFdy( vLeafView ) ) ), normalize( vLeafView ) ) );
if ( texture2D( uLeafMap, vLeafUv ).a * smoothstep( 0.04, 0.32, ed ) < 0.5 ) discard;`)
        // smooth crown-bent normal, never flipped toward the inside of the crown on back-facing cards:
        // GTAO then sees the crown shell as an open surface (leaf-on-leaf occlusion only where it is deep)
        .replace('#include <normal_fragment_begin>', `float faceDirection = gl_FrontFacing ? 1.0 : - 1.0;
vec3 normal = normalize( vNormal );
vec3 _V = normalize( - vLeafView );
float _nv = dot( normal, _V );
// crown normals on the far side of a crown face AWAY from the camera: GTAO then integrates a hemisphere behind the
// card and returns ~0 (leaf-shaped black voids). Mirror them into the view hemisphere first.
if ( _nv < 0.0 ) normal = normalize( normal - 2.0 * _nv * _V );
normal = normalize( normal + _V * 0.35 );`);
    }
  };
  v.customProgramCacheKey = () => 'treePrepass3' + (tl ? 'T5' : leafAtlas ? 'L' : 'B') + (mat.userData.treeLod ? 'D' : '');
  v.blending = THREE.NoBlending;
  // prepass alpha = SMOOTHNESS for the engine's screen-space reflections (rough bark, matte-ish leaves)
  v.opacity = leafAtlas ? 0.3 : 0.1; v.userData.smoothness = v.opacity;
  return v;
}

// --------------------------------------------------------------------------------- bark
/** r3b bark wound table (shared by every bark material): A = surface centre xyz + half width, B = stem axis xyz + half height */
export const SCARS = { uScarA: { value: Array.from({ length: 48 }, () => new THREE.Vector4(0, -100, 0, 0.01)) }, uScarB: { value: Array.from({ length: 48 }, () => new THREE.Vector4(0, 1, 0, 0.01)) } };
export function makeBarkMaterial(ctx, tex, o = {}) {
  const m = new THREE.MeshStandardMaterial({
    name: 'tree_bark_' + (o.name || ''),
    map: tex.map, normalMap: tex.normalMap, roughnessMap: tex.ormMap, aoMap: tex.ormMap, aoMapIntensity: 1.0,
    color: new THREE.Color(o.color ?? 0xffffff), roughness: 1.0, metalness: 0.0,
    normalScale: new THREE.Vector2(o.normalScale ?? 1.0, o.normalScale ?? 1.0),
  });
  const U = {
    uMossColor: { value: new THREE.Color(o.mossColor ?? 0x3d4d1a) }, uLichenColor: { value: new THREE.Color(o.lichenColor ?? 0x9aa58e) },
    uNoiseTex: { value: ctx.noiseTexture }, uStreak: { value: o.streak ?? 0.5 },
    uWetness: ctx.env.uniforms.uWetness, uWind: ctx.env.uniforms.uWind,
    uRainOccMap: ctx.env.uniforms.uRainOccMap, uRainOccBounds: ctx.env.uniforms.uRainOccBounds, uRainOccValid: ctx.env.uniforms.uRainOccValid,
    uScarA: SCARS.uScarA, uScarB: SCARS.uScarB,
  };
  m.userData.barkUniforms = U;
  // r7 s3 GROUND step 3 (tree-root junction): the PT junction marker on ?ctjunction pages (JUNCTION_CLASS.tree = 4, a literal so contact/junction.js stays off default pages)
  if (ctx.params?.has('ctjunction') && ctx.params.get('ctjunction') !== '0') m.userData.pmJunction = { cls: 4, name: 'tree' };
  const noCollar = ctx.params?.get('mtcollar') === '0';   // ?mtcollar=0: no flat soil-splash collar (a per-hit / RT ground junction replaces it); default = collar
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, U);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
attribute vec3 barkInfo; attribute vec3 barkTint; attribute vec2 barkMix; attribute vec3 barkYoung; attribute vec2 barkScar;
varying vec3 vBarkInfo; varying vec3 vBarkW; varying vec3 vBarkN; varying float vBarkH;
varying vec3 vBarkTint; varying vec2 vBarkMix; varying vec3 vBarkYoung; varying vec2 vBarkScar;`)
      .replace('#include <uv_vertex>', `#include <uv_vertex>
vBarkTint = barkTint; vBarkMix = barkMix; vBarkYoung = barkYoung; vBarkScar = barkScar;
vBarkInfo = barkInfo; vBarkW = ( modelMatrix * vec4( position, 1.0 ) ).xyz; vBarkN = normalize( mat3( modelMatrix ) * normal ); vBarkH = vBarkW.y - treeBase.y;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
uniform float uStreak, uWetness; uniform vec3 uMossColor, uLichenColor; uniform sampler2D uNoiseTex; uniform vec4 uWind;
${RAIN_OCC_GLSL}
varying vec3 vBarkInfo; varying vec3 vBarkW; varying vec3 vBarkN; varying float vBarkH;
varying vec3 vBarkTint; varying vec2 vBarkMix; varying vec3 vBarkYoung; varying vec2 vBarkScar;
#define uMoss vBarkMix.x
#define uLichen vBarkMix.y
#define uYoung vBarkYoung
#define TRI( sc, ch ) ( texture2D( uNoiseTex, P.zy * sc ).ch * tw.x + texture2D( uNoiseTex, P.xz * sc ).ch * tw.y + texture2D( uNoiseTex, P.xy * sc ).ch * tw.z )
float barkMossM = 0.0; float barkStreak = 0.0; float barkWetSide = 0.0; float barkWood = 0.0; float barkScarH = 0.0;
uniform vec4 uScarA[ 48 ]; uniform vec4 uScarB[ 48 ];
float barkScarQ( vec3 P, float idx ) {   // lens-shaped 'cat face' distance (1 = wound rim): pointed top and bottom, ragged
  if ( idx < 0.0 ) return 9.0;
  int i = int( idx );
  vec4 A = uScarA[ i ], B = uScarB[ i ];
  vec3 d = P - A.xyz; float al = dot( d, B.xyz ); vec3 pp = d - B.xyz * al;
  float a = clamp( al / B.w, - 1.5, 1.5 );
  float wl = A.w * max( 0.05, 1.0 - 0.75 * a * a ) * ( 1.0 + 0.18 * sin( al * 19.0 + A.x * 7.0 ) + 0.1 * sin( al * 47.0 + A.z ) );
  return length( vec2( al / B.w, length( pp ) / wl ) );
}
// smooth (quintic) 3-D gradient noise for the micro relief: C2-continuous, so its screen derivatives never facet
vec3 bkHash3( vec3 p3 ) { p3 = fract( p3 * vec3( 0.1031, 0.1030, 0.0973 ) ); p3 += dot( p3, p3.yxz + 33.33 ); return fract( ( p3.xxy + p3.yxx ) * p3.zyx ) * 2.0 - 1.0; }
float bkNoise( vec3 p ) {
  vec3 i = floor( p ), f = fract( p ); vec3 u = f * f * f * ( f * ( f * 6.0 - 15.0 ) + 10.0 );
  float a = dot( bkHash3( i ), f ), b = dot( bkHash3( i + vec3( 1.0, 0.0, 0.0 ) ), f - vec3( 1.0, 0.0, 0.0 ) );
  float c = dot( bkHash3( i + vec3( 0.0, 1.0, 0.0 ) ), f - vec3( 0.0, 1.0, 0.0 ) ), d = dot( bkHash3( i + vec3( 1.0, 1.0, 0.0 ) ), f - vec3( 1.0, 1.0, 0.0 ) );
  float e = dot( bkHash3( i + vec3( 0.0, 0.0, 1.0 ) ), f - vec3( 0.0, 0.0, 1.0 ) ), g = dot( bkHash3( i + vec3( 1.0, 0.0, 1.0 ) ), f - vec3( 1.0, 0.0, 1.0 ) );
  float h = dot( bkHash3( i + vec3( 0.0, 1.0, 1.0 ) ), f - vec3( 0.0, 1.0, 1.0 ) ), k = dot( bkHash3( i + vec3( 1.0 ) ), f - vec3( 1.0 ) );
  return mix( mix( mix( a, b, u.x ), mix( c, d, u.x ), u.y ), mix( mix( e, g, u.x ), mix( h, k, u.x ), u.y ), u.z );
}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
diffuseColor.rgb *= vBarkTint;
{
  vec3 wn = normalize( vBarkN );
  vec3 P = vBarkW;
  vec3 tw = pow( abs( wn ), vec3( 4.0 ) ); tw /= ( tw.x + tw.y + tw.z );
  float n1 = TRI( 0.45, g );
  float n2 = TRI( 1.9, b );
  float n3 = TRI( 3.7, a );
  float n4 = TRI( 0.9, r );
  // young bark (thin shoots) keeps its own colour
  float lum = dot( diffuseColor.rgb, vec3( 0.333 ) );
  vec3 young = uYoung * ( 0.75 + 2.2 * lum ) * ( 0.85 + 0.3 * n2 );
  diffuseColor.rgb = mix( young, diffuseColor.rgb, vBarkInfo.x );
  // large-scale tonal drift along the trunk (no uniform clay look)
  diffuseColor.rgb *= 0.88 + 0.14 * n4 + 0.12 * n1;
  // moss: up-facing and north-facing (-z) sides, thick old wood, near the ground, broken by noise
  float up = wn.y, north = - wn.z;
  // r3: moss mainly on the north side, the trunk foot and upper faces of big limbs, not an all-over green film
  float mm = up * 0.5 + north * 0.6 + vBarkInfo.z * 0.45 + ( n1 - 0.5 ) * 1.2 + ( n2 - 0.5 ) * 0.55 - 0.62;
  barkMossM = smoothstep( 0.05, 0.4, mm ) * uMoss * vBarkInfo.x;
  vec3 mcol = uMossColor * mix( 0.6, 1.4, n3 ) * mix( vec3( 1.0 ), vec3( 1.18, 1.12, 0.68 ), n2 * 0.6 );
  diffuseColor.rgb = mix( diffuseColor.rgb, mcol, barkMossM );
  // lichen: pale grey-green crusts and rosettes in patches, more on the shaded/north side
  float lp = TRI( 0.55, g ) * 0.55 + TRI( 1.3, b ) * 0.3 + n3 * 0.15 + north * 0.15;
  float lm = smoothstep( 0.56, 0.66, lp ) * smoothstep( 0.3, 0.6, n1 ) * uLichen * 2.4 * vBarkInfo.x;
  vec3 lcol = uLichenColor * ( 0.8 + 0.45 * n2 ) * mix( vec3( 1.0 ), vec3( 0.86, 1.05, 0.9 ), uWetness );
  diffuseColor.rgb = mix( diffuseColor.rgb, lcol, clamp( lm, 0.0, 0.85 ) * ( 1.0 - barkMossM ) );
  // stemflow: darker wet streaks running down the trunk in the rain, plus soil splash at the foot
  vec2 sp = vec2( atan( wn.z, wn.x ) * 2.0 + P.x * 0.7, P.y * 0.08 );
  float st = texture2D( uNoiseTex, vec2( sp.x * 0.35, sp.y ) ).g * 0.7 + texture2D( uNoiseTex, vec2( sp.x * 0.9, sp.y * 2.0 ) ).b * 0.3;
  // r6 (a5-detail#11): a few narrow runs (the mid-contour ridge of the stretched noise) broken along the height; the
  // old smoothstep band of the same noise drew a field of parallel stripes (the hackberry read as banded marble)
  float stRun = 1.0 - abs( st * 2.0 - 1.0 );
  float stBrk = texture2D( uNoiseTex, vec2( sp.x * 0.13 + 0.41, P.y * 0.35 ) ).r;
  barkStreak = smoothstep( 0.62, 0.95, stRun ) * smoothstep( 0.38, 0.6, stBrk ) * uStreak * clamp( uWetness * 1.3, 0.0, 1.0 ) * vBarkInfo.x * ( 1.0 - barkMossM * 0.6 );
  diffuseColor.rgb *= 1.0 - 0.26 * barkStreak;
  // rain-exposed side (windward + upper faces, open sky): wetter, ~40 % darker together with the library wetting, glossier
  vec2 wd = uWind.xy / max( length( uWind.xy ), 1e-3 );
  float wsd = clamp( - dot( wn.xz, wd ) * 0.75 + wn.y * 0.45 + 0.2, 0.0, 1.0 );
  barkWetSide = smoothstep( 0.2, 0.8, wsd ) * rainExposure( P, 0.8 ) * clamp( uWetness * 1.2, 0.0, 1.0 ) * ( 1.0 - barkMossM * 0.5 );
  diffuseColor.rgb *= 1.0 - 0.24 * barkWetSide;
  float foot = 1.0 - smoothstep( 0.0, 0.45, vBarkH + ( n2 - 0.5 ) * 0.2 );   // soil splash / damp collar at the foot
  diffuseColor.rgb = mix( diffuseColor.rgb, diffuseColor.rgb * vec3( 0.62, 0.58, 0.52 ), foot * 0.6 );
  // r3b wounds: old bark wounds (exposed silvered wood with checks, rolled callus lip) and pruning-cut faces (rings + radial checks)
  vec3 wood = vec3( 0.2, 0.185, 0.16 ) * ( 0.8 + 0.4 * n2 ) * mix( 1.0, 0.6, clamp( uWetness, 0.0, 1.0 ) );   // weathered grey wood
  if ( vBarkScar.y > 0.5 ) {
    float code = floor( vBarkScar.y + 0.5 );
    float q = min( barkScarQ( P, mod( code, 64.0 ) - 1.0 ), barkScarQ( P, floor( code / 64.0 ) - 1.0 ) );
    if ( q < 1.3 ) {
      float core = smoothstep( 0.86, 0.74, q );
      float lip = exp( - pow( ( q - 0.97 ) / 0.13, 2.0 ) );
      // grain and checks run ALONG the stem (lines vary across it); decayed, darker heart; wet = darker
      float across = dot( P.xz, vec2( 0.83, 0.56 ) ) * 150.0 + n2 * 5.0 + ( n1 - 0.5 ) * 12.0;
      float grain = 0.5 + 0.5 * sin( across );
      float check = smoothstep( 0.93, 0.995, abs( sin( across * 0.23 + n3 * 3.0 ) ) );
      float decay = smoothstep( 0.55, 0.15, q ) * smoothstep( 0.4, 0.7, n1 + 0.2 );
      barkScarH = - 0.02 * smoothstep( 0.92, 0.5, q ) + 0.016 * lip - 0.004 * check * core;   // sunken wood, rolled callus (bump only)
      vec3 w2 = wood * ( 0.78 + 0.22 * grain ) * ( 1.0 - 0.6 * check ) * mix( 1.0, 0.45, decay );
      diffuseColor.rgb = mix( diffuseColor.rgb * ( 1.0 - 0.12 * lip ), w2, core );
      barkMossM *= 1.0 - core;
      barkWood = max( barkWood, core );
    }
  }
  if ( vBarkScar.x > 0.5 ) {
    {   // cut face: uv = (radius 0..1, angle)
      float rr = vMapUv.x, ang = vMapUv.y;
      float rings = 0.5 + 0.5 * sin( rr * 70.0 + n2 * 3.0 );
      float checks = smoothstep( 0.9, 1.0, abs( sin( ang * 3.0 + n1 * 4.0 ) ) ) * smoothstep( 0.15, 0.9, rr );
      vec3 face = wood * ( 0.88 + 0.12 * rings ) * ( 1.0 - 0.45 * checks ) * mix( 0.75, 1.0, smoothstep( 0.0, 0.25, rr ) );
      float lip = smoothstep( 0.78, 0.96, rr );        // callus collar rolling over the cut edge: bark coloured
      diffuseColor.rgb = mix( face, diffuseColor.rgb, lip );
      barkWood = 1.0 - lip;
      barkMossM *= lip;
    }
  }
}`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
roughnessFactor = mix( roughnessFactor, 0.97, barkMossM );
roughnessFactor = mix( roughnessFactor, 0.35, barkStreak );
roughnessFactor = mix( roughnessFactor, 0.45, barkWetSide * 0.7 );
roughnessFactor = mix( roughnessFactor, mix( 0.82, 0.5, clamp( uWetness, 0.0, 1.0 ) ), barkWood );`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
normal = normalize( mix( normal, nonPerturbedNormal, max( barkMossM * 0.7, barkWood * 0.75 ) ) );
if ( barkScarH != 0.0 ) { // wound relief at any distance (screen-space bump of the analytic height)
  vec2 dH = vec2( dFdx( barkScarH ), dFdy( barkScarH ) );
  vec3 dpx = dFdx( - vViewPosition ), dpy = dFdy( - vViewPosition );
  vec3 r1 = cross( dpy, normal ), r2 = cross( normal, dpx );
  float det = dot( dpx, r1 );
  normal = normalize( abs( det ) * normal - sign( det ) * ( dH.x * r1 + dH.y * r2 ) );
}
{ // micro relief layer (world space, ~3-8 mm) below ~4.5 m: bark stays crisp at 0.6-1.5 m where the texture magnifies
  float fadeD = 1.0 - smoothstep( 1.5, 4.5, length( vViewPosition ) );
  if ( fadeD > 0.0 ) {
    vec3 P = vBarkW;
    float fp = length( fwidth( P ) );                                   // pixel footprint (m)
    float o1 = 1.0 - smoothstep( 0.35, 0.7, fp * 110.0 ), o2 = 1.0 - smoothstep( 0.35, 0.7, fp * 260.0 );
    float hm = bkNoise( P * 110.0 ) * 0.0022 * o1 + bkNoise( P * 260.0 + 7.1 ) * 0.0011 * o2 + bkNoise( P * 38.0 + 3.3 ) * 0.003;
    hm += barkWood * bkNoise( vec3( P.x * 320.0, P.y * 24.0, P.z * 320.0 ) ) * 0.0016 * o1;   // wood grain along the stem on wounds / cuts
    vec2 dH = vec2( dFdx( hm ), dFdy( hm ) ) * fadeD * ( 1.0 - barkMossM * 0.6 );
    vec3 dpx = dFdx( - vViewPosition ), dpy = dFdy( - vViewPosition );
    vec3 r1 = cross( dpy, normal ), r2 = cross( normal, dpx );
    float det = dot( dpx, r1 );
    normal = normalize( abs( det ) * normal - sign( det ) * ( dH.x * r1 + dH.y * r2 ) );
  }
}`)
      .replace('#include <aomap_fragment>', `#include <aomap_fragment>
reflectedLight.indirectDiffuse *= vBarkInfo.y;
reflectedLight.indirectSpecular *= vBarkInfo.y;
reflectedLight.directDiffuse *= mix( 1.0, vBarkInfo.y, 0.35 );`);
    if (noCollar) shader.fragmentShader = shader.fragmentShader.replace(', foot * 0.6 );', ', 0.0 );');   // ?mtcollar=0
  };
  m.customProgramCacheKey = () => 'treeBark6' + (noCollar ? '|nocollar' : '');
  applyWind(m, ctx, { attribute: true, amp: o.amp ?? 0.08, flutter: 0.0, freq: o.freq ?? 0.7 });
  chainTreeBase(m);
  if (ctx.mats?.applyWetness) {
    try { ctx.mats.applyWetness(m, { exposure: 'auto', puddles: false, porosity: 0.38, wetRough: 0.5 }); } catch (e) { console.warn('[trees] applyWetness(bark) failed', e); }
  }
  return m;
}

// r6: a true leaf far away is 1-3 px: at its natural mip (7-8) the 256-px blade cell is 1-2 texels mixed with its
// neighbours and the alpha test eats the leaf (bare far crowns). The blade atlas is sampled at most at mip TL_MAX_LOD
// (cell >= 16 texels: the leaf silhouette survives, the sub-pixel triangle itself gives the right coverage under MSAA).
export const TL_MAX_LOD = 4.0;
const TL_MAP_FRAGMENT = `
float tlLodK = exp2( min( 0.0, ${TL_MAX_LOD.toFixed(1)} - leafMipLod( vMapUv ) ) );
#ifdef USE_MAP
{
  vec4 sampledDiffuseColor = textureGrad( map, vMapUv, dFdx( vMapUv ) * tlLodK, dFdy( vMapUv ) * tlLodK );
  #ifdef DECODE_VIDEO_TEXTURE
    sampledDiffuseColor = sRGBTransferEOTF( sampledDiffuseColor );
  #endif
  diffuseColor *= sampledDiffuseColor;
}
#endif`;
// the same clamp for the shadow / distance casters (three's depth + distance shaders sample map in map_fragment)
const TL_MAP_FRAGMENT_DEPTH = `
#ifdef USE_MAP
{
  vec2 _dx = dFdx( vMapUv ), _dy = dFdy( vMapUv );
  float _l = 0.5 * log2( max( max( dot( _dx * vec2( 2048.0, 2560.0 ), _dx * vec2( 2048.0, 2560.0 ) ), dot( _dy * vec2( 2048.0, 2560.0 ), _dy * vec2( 2048.0, 2560.0 ) ) ), 1e-8 ) );
  float _k = exp2( min( 0.0, ${TL_MAX_LOD.toFixed(1)} - _l ) );
  diffuseColor *= textureGrad( map, vMapUv, _dx * _k, _dy * _k );
}
#endif`;
// --------------------------------------------------------------------------------- leaves (cards and true geometry)
/**
 * o: { name, amp, flutter, freq, specOcc, nrmScale, translAmb, dirAO, roughness, wetRough,
 *      trueLeaf: false | true (instanced true-leaf mesh with the blade atlas: atlas = { color, normal, W, H }),
 *      sss: library SSS sheet params (null = module fallback translucency) }
 */
export function makeLeafMaterial(ctx, atlas, o = {}) {
  const TL = !!o.trueLeaf;
  const m = new THREE.MeshStandardMaterial({
    name: (TL ? 'tree_leafTL_' : 'tree_leaf_') + (o.name || ''),
    map: atlas.color, alphaTest: 0.5, alphaToCoverage: true, side: THREE.DoubleSide,
    vertexColors: true, roughness: o.roughness ?? 0.55, metalness: 0.0,
    color: new THREE.Color(o.color ?? 0xffffff),
  });
  const U = {
    uLeafNrm: { value: atlas.normal }, uNrmScale: { value: o.nrmScale ?? 0.9 }, uTranslAmb: { value: o.translAmb ?? 0.3 },
    uWetRough: { value: o.wetRough ?? 0.36 }, uWetness: ctx.env.uniforms.uWetness,
    uSpecOcc: { value: o.specOcc ?? 0.7 }, uDirAO: { value: o.dirAO ?? 0.2 },
    uAtlasPx: { value: new THREE.Vector2(atlas.W || 4096, atlas.H || 4096) },
  };
  m.userData.leafUniforms = U;
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, U);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
attribute float leafAO; attribute vec4 leafParam;
varying float vLeafAO; varying vec4 vLeafParam;`)
      .replace('#include <color_vertex>', `#include <color_vertex>
vLeafAO = leafAO; vLeafParam = leafParam;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
${TL ? '#define TREE_TL\nvarying vec4 vTL;' + (o.dbg ? '\n#define TL_DBG' : '') : ''}
uniform sampler2D uLeafNrm;
uniform float uNrmScale, uTranslAmb, uWetRough, uWetness, uSpecOcc, uDirAO;
uniform vec2 uAtlasPx;
varying float vLeafAO; varying vec4 vLeafParam;
#define uTransl vLeafParam.x
#define uUnder vLeafParam.y
#define uSheen vLeafParam.w
float leafLod = 0.0;   // atlas mip level (log2 texels per pixel), set before the alpha test
float leafTwig = 0.0;  // true-leaf billboard twig / petiole (opaque bark cell)
float leafDrop = 0.0;  // rain drop at a leaf tip
float leafNeedle = 0.0;  // fix1: pad needles (waxy sheen)
float leafNeedleUp = 0.0;  // fix1: ... with the sky-bent normal (no per-face flip)
float leafMipLod( vec2 uv ) {
  vec2 dx = dFdx( uv * uAtlasPx ), dy = dFdy( uv * uAtlasPx );
  return 0.5 * log2( max( max( dot( dx, dx ), dot( dy, dy ) ), 1e-8 ) );
}
mat3 leafTBN( vec3 eye_pos, vec3 surf_norm, vec2 uv ) {
  vec3 q0 = dFdx( eye_pos ); vec3 q1 = dFdy( eye_pos );
  vec2 st0 = dFdx( uv ); vec2 st1 = dFdy( uv );
  vec3 N = surf_norm;
  vec3 q1perp = cross( q1, N ); vec3 q0perp = cross( N, q0 );
  vec3 T = q1perp * st0.x + q0perp * st1.x;
  vec3 B = q1perp * st0.y + q0perp * st1.y;
  float det = max( dot( T, T ), dot( B, B ) );
  float scale = ( det == 0.0 ) ? 0.0 : inversesqrt( det );
  return mat3( T * scale, B * scale, N );
}`)
      .replace('#include <alphatest_fragment>', `
#ifdef TREE_TL
leafTwig = step( 0.5, vTL.x ) * step( vTL.x, 1.5 );
leafDrop = step( 2.5, vTL.x );
leafNeedle = step( vTL.x, - 0.5 );
leafNeedleUp = leafNeedle * step( - 1.5, vTL.x );
if ( vTL.w < 0.002 ) discard;
#ifdef TL_DBG
diffuseColor.rgb = vTL.x > 1.5 ? vec3( 0.0, 0.0, 1.0 ) : vTL.x > 0.5 ? vec3( 1.0, 0.0, 0.0 ) : vTL.z < 0.0 ? vec3( 1.0, 0.0, 1.0 ) : vTL.y > 1.5 ? vec3( 1.0, 0.45, 0.0 ) : vTL.y > 0.5 ? vec3( 0.85, 0.85, 0.0 ) : vec3( 0.0, 0.5, 0.0 );   // r6: twig red, petiole magenta, band 0 green / 1 yellow / 2 orange
#endif
if ( leafDrop > 0.5 ) { diffuseColor = vec4( 0.012, 0.014, 0.015, 1.0 ); leafTwig = 1.0; }   // water: dark body, all specular
{ // real leaves are thin: fade only the last few degrees edge-on (no shimmering slivers)
  vec3 gN = normalize( cross( dFdx( vViewPosition ), dFdy( vViewPosition ) ) );
  float ed = abs( dot( gN, normalize( vViewPosition ) ) );
  diffuseColor.a *= mix( smoothstep( 0.015, 0.1, ed ), 1.0, leafTwig );
}
#else
{ // thin out cards seen edge-on (no long bright 'straw' slivers / smeared streaks)
  vec3 gN = normalize( cross( dFdx( vViewPosition ), dFdy( vViewPosition ) ) );
  float ed = abs( dot( gN, normalize( vViewPosition ) ) );
  diffuseColor.a *= smoothstep( 0.07, 0.38, ed );
}
#endif
#ifdef ALPHA_TO_COVERAGE
{ // mip-aware alpha-to-coverage: crisp one-pixel leaf edges while a texel is <= 1 px, then a soft partial-coverage
  // ramp around the (coverage-preserving) 0.5 threshold, so far crowns resolve as soft leaf masses under 4x MSAA
  float fw = max( fwidth( diffuseColor.a ), 1e-4 );
  float kS = 1.0 / fw;
  #ifdef TREE_TL
  // r6: a true leaf is its own triangle pair: keep its alpha binary (no A2C dither screen-door on 1-3 px far leaves; the
  // geometric MSAA coverage of the tiny quad already antialiases it)
  float k = max( kS, 5.0 );
  #else
  float k = mix( kS, min( kS, 2.4 ), smoothstep( 0.5, 2.5, leafLod ) );
  #endif
  diffuseColor.a = clamp( ( diffuseColor.a - 0.5 ) * k + 0.5, 0.0, 1.0 );
  if ( diffuseColor.a < 0.03 ) discard;
}
#else
  if ( diffuseColor.a < alphaTest ) discard;
#endif
if ( ! gl_FrontFacing && leafTwig < 0.5 && leafNeedleUp < 0.5 ) { // the back of a card / leaf shows undersides: slightly paler, yellower and darker
  // (no wax), never grey-white; light coming THROUGH the leaf is added by the translucency terms
  float l = dot( diffuseColor.rgb, vec3( 0.3, 0.55, 0.15 ) );
  vec3 under = mix( diffuseColor.rgb, vec3( l ), 0.3 ) * vec3( 1.1, 1.05, 0.66 );
  diffuseColor.rgb = mix( diffuseColor.rgb, under, clamp( uUnder * 3.0, 0.0, 0.65 ) ) * ( 1.0 - 0.6 * uUnder );
}
// rain: a water film darkens the leaf a little (less scattering out of the cuticle); the sheen is in the roughness
diffuseColor.rgb *= 1.0 - 0.14 * clamp( uWetness, 0.0, 1.0 ) * ( 1.0 - leafTwig * 0.5 );`)
      .replace('#include <map_fragment>', `leafLod = leafMipLod( vMapUv );
#ifdef TREE_TL
TL_MAP_FRAGMENT
#else
#include <map_fragment>
#endif`.replace('TL_MAP_FRAGMENT', TL_MAP_FRAGMENT))
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
roughnessFactor = mix( vLeafParam.z, 0.75, leafTwig );
// wet film (rain): glossier, per species (uSheen), never below 0.35 (no white glitter)
roughnessFactor = mix( roughnessFactor, min( roughnessFactor, uWetRough ), clamp( uWetness * 0.85 * uSheen, 0.0, 1.0 ) );
if ( ! gl_FrontFacing ) roughnessFactor = min( roughnessFactor + 0.18, 0.9 );   // matte undersides
// many leaves per pixel: the per-leaf normal spread becomes roughness (Toksvig-like), kills sub-pixel glitter at 8-30 m
roughnessFactor = mix( roughnessFactor, max( roughnessFactor, 0.62 ), smoothstep( 0.6, 3.0, leafLod ) );
roughnessFactor = max( roughnessFactor, 0.35 );
#ifndef TREE_TL
// r5: a CARD stands for a whole spray (dozens of leaves at random tilts): its aggregate roughness is high, so the sky
// no longer mirrors in up-facing cards as pale grey-white smears (半亭 osmanthus); true leaves keep their own gloss
roughnessFactor = max( roughnessFactor, mix( 0.58, 0.68, smoothstep( 0.0, 1.5, leafLod ) ) );
#endif
roughnessFactor = mix( roughnessFactor, 0.06, leafDrop );
roughnessFactor = mix( roughnessFactor, min( roughnessFactor, 0.5 ), leafNeedle );   // fix1: waxy needles (a grey-green sky sheen on pad tops)`)
      .replace('#include <normal_fragment_begin>', `
float faceDirection = gl_FrontFacing ? 1.0 : - 1.0;
#ifdef TREE_TL
vec3 normal = normalize( vNormal ) * mix( faceDirection, 1.0, max( leafTwig, leafNeedleUp ) );   // real leaf: two-sided normal (fix1: pad needles keep their sky-bent normal)
#else
vec3 normal = normalize( vNormal );   // crown-bent normal, NOT flipped for back faces (crown volume shading)
#ifdef MLIB_SSS
{ // SSS sheet: light passes the crown shell toward the viewer, so face the shading normal toward the viewer's side of
  // the shell (inside a crown / under the canopy it points down at the visitor): back-lit leaves glow, outer shell unchanged
  float _sv = dot( normal, normalize( vViewPosition ) );   // vViewPosition points from the surface to the eye
  float _s = smoothstep( - 0.25, 0.25, _sv ) * 2.0 - 1.0;
  normal = normalize( normal * _s + normalize( vViewPosition ) * ( 1.0 - abs( _s ) ) * 0.6 + 1e-4 );
}
#endif
#endif
vec3 nonPerturbedNormal = normal;
float leafTrMask = 1.0;`)
      .replace('#include <normal_fragment_maps>', `
if ( leafTwig < 0.5 ) { // per-leaf tilt from the normal atlas (tangent frame from screen derivatives of the atlas uv)
  #ifdef TREE_TL
  vec4 nt = textureGrad( uLeafNrm, vMapUv, dFdx( vMapUv ) * tlLodK, dFdy( vMapUv ) * tlLodK );
  #else
  vec4 nt = texture2D( uLeafNrm, vMapUv );
  #endif
  vec2 nxy = ( nt.xy * 2.0 - 1.0 ) * uNrmScale * ( 1.0 - 0.7 * smoothstep( 1.0, 3.5, leafLod ) );   // no per-pixel shading noise far away
  vec3 mapN = vec3( nxy, sqrt( max( 1.0 - dot( nxy, nxy ), 0.04 ) ) );
  mat3 tbn = leafTBN( - vViewPosition, normal, vMapUv );
  normal = normalize( tbn * mapN );
  leafTrMask = nt.z;
}
#ifdef MLIB_SSS
mlSssT = uTransl * leafTrMask * mix( 1.0, min( vLeafAO, 1.0 ), 0.6 ) * ( 1.0 - leafTwig );
#endif`)
      .replace('#include <lights_physical_pars_fragment>', `#include <lights_physical_pars_fragment>
vec3 leafTransl( const in IncidentLight L, const in vec3 N, const in vec3 V ) {
  float back = saturate( dot( - N, L.direction ) );
  float fwd = pow( saturate( dot( V, - L.direction ) ), 4.0 );
  return L.color * ( 0.3 * back + 0.85 * fwd * ( 0.35 + 0.65 * back ) );
}`)
      .replace('#include <lights_fragment_begin>', () => {
        const chunk = THREE.ShaderChunk.lights_fragment_begin.split('RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );')
          .join('RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );\n\t\t#ifndef MLIB_SSS\n\t\tleafTr += leafTransl( directLight, geometryNormal, geometryViewDir );\n\t\t#endif');
        return 'vec3 leafTr = vec3( 0.0 );\n' + chunk;
      })
      .replace('#include <aomap_fragment>', `#include <aomap_fragment>
{
  #ifdef TREE_TL
  // r6 (a5-detail#20): a real blade deep in a dense crown still gets light scattered / transmitted by the leaves around it:
  // the crown occlusion never takes it below ~1/3 of the open ambient (the r5 osmanthus interior read black)
  float ao = max( vLeafAO, 0.34 );
  #else
  float ao = vLeafAO;
  #endif
  vec3 tcol = pow( max( material.diffuseColor, vec3( 0.0 ) ), vec3( 0.85 ) ) * vec3( 1.05, 1.12, 0.6 );
  reflectedLight.directDiffuse *= mix( 1.0, ao, uDirAO );
  reflectedLight.directSpecular *= min( ao, 1.0 );
  #ifndef MLIB_SSS
  reflectedLight.directDiffuse += leafTr * tcol * uTransl * leafTrMask * mix( 1.0, ao, 0.6 ) * ( 1.0 - leafTwig );
  #endif
  reflectedLight.indirectDiffuse *= ao;
  #if defined( USE_ENVMAP ) && ! defined( MLIB_SSS )
    // sky light THROUGH the leaf (undersides glow instead of going black); occluded less than reflected light
    reflectedLight.indirectDiffuse += getIBLIrradiance( - geometryNormal ) * tcol * uTranslAmb * leafTrMask * min( ao, 1.0 ) * sqrt( min( ao, 1.0 ) ) * ( 1.0 - leafTwig );
  #endif
  float aoS = min( ao, 1.0 );
  reflectedLight.indirectSpecular *= mix( mix( aoS * aoS * uSpecOcc, aoS * 0.85, leafNeedle ), 1.4, leafDrop );   // fix1: glossy pad needles keep their sky sheen
  #ifndef TREE_TL
  reflectedLight.indirectSpecular *= 0.5 * mix( 0.6, 1.0, leafTrMask );   // r5: sky specular x card self-occlusion (leaf-on-leaf inside the spray)
  #endif
}`);
  };
  m.customProgramCacheKey = () => (TL ? 'treeLeafTL4' : 'treeLeaf6');
  if (TL) {
    applyWind(m, ctx, { attribute: false, amp: o.amp ?? 0.1, flutter: o.flutter ?? 0.02, freq: o.freq ?? 0.8 });
    chainTrueLeaf(m);
    // shadow casters: the blade atlas alpha + the instanced shaping (wind.js built them with the map, alphaTest, side)
  } else {
    applyWind(m, ctx, { attribute: true, amp: o.amp ?? 0.1, flutter: o.flutter ?? 0.02, freq: o.freq ?? 0.8 });
    chainTreeBase(m, !o.noLod);
  }
  // r3b: translucency through the library's thin-sheet SSS (direct sun / moon / lamps + sky / gi behind the leaf)
  if (o.sss && ctx.mats?.upgrade && !ctx.params?.has('treeNoSss')) {
    try { ctx.mats.upgrade(m, { sss: { mode: 'sheet', ...o.sss }, skyVis: false }); }
    catch (e) { console.warn('[trees] mats.upgrade(sss) failed', e); }
  }
  m.userData.translucency = Math.min(1, o.sss?.strength ?? 0.6);
  return m;
}

// --------------------------------------------------------------------------------- rain drops at true-leaf tips (r3b)
// Drops are instances of kind 3 drawn with the true-leaf material itself (own InstancedMesh: icosphere template), so they
// share its programs (beauty, shadow, prepass, TAA velocity twins). Size x wetness, gone beyond the swap distance.
