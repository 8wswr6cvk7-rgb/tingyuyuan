// GI cover map (fix 3): the engine's rain-occlusion height map (core/rainocc.js: highest solid surface above
// each xz) WITHOUT rocks. GI uses "something solid above this surface" as its indoor / outdoor rule (complete sun
// shadow + GI fill under cover, the engine's partial overcast shadow + fill AO in the open, roof side test of the
// probe gather, sun shading of the bake). With rocks in the map a Taihu rock counted as covered by its own
// overhangs (77 % of the hero rock 冠云, 90 % of the dripSide foreground rock, 9-21 % of the pond-bank rocks) and
// got the interior treatment. Here, wherever the highest surface IS a rock (rocks-only channel of rainocc,
// objects tagged terrainFeature = rockery), the texel becomes open (-100); a roof / eave / floor above a rock keeps
// its height, so rocks under eaves stay covered. Foliage and plants are not in the rain-occlusion map anyway.
// Built on the CPU from ctx.rainOcc.heightAt / rockHeightAt (same texel grid and bounds) once, at bake start.
//
// Round 5 (detail#5, the toothed dark band along the eave drip lines on the 阶沿石 / plinths):
//  * thin members are dropped from the map: a morphological OPENING of the height field (5 x 5 texels = 15.6 cm:
//    min then max filter) removes everything narrower than ~12 cm — rafter tails, tile drip ends, rail bars —
//    while eaves, roofs, floors and columns keep their outline (the vertical projection of the rafter tails was the
//    tooth pattern: tooth spacing = rafter spacing);
//  * the materials no longer switch the cover rule per texel: giCovSoft() returns the FRACTION of a disc around
//    the surface point that is under cover, with a radius that grows with the cover's height above the receiver
//    (penumbra 6 cm per metre: ~18 cm at the 阶沿石 3 m under the eave, clamped 3-35 cm) — the partial (overcast)
//    sun fill fades in across the drip line instead of stepping. ?gicovsoft=0 = old hard rule (A/B),
//    _dbg.setCovSoft(slope, rMin, rMax, on). The bake (probe positions) keeps the hard height test.
import * as THREE from 'three';

/** GLSL (after RAIN_OCC_GLSL, which declares the bounds / valid uniforms): structure cover height at xz */
export const COVER_GLSL = /* glsl */`
uniform sampler2D uGiCovMap; uniform float uGiCovOn;
uniform vec4 uGiCovSoft;   // x penumbra slope (m per m of cover height), y min radius, z max radius (m), w 1 = soft rule
// explicit LOD: no implicit-derivative fetches in the bake's divergent branches (ANGLE / D3D11 failed to link)
float giCovHeight( vec2 xz ) {
  vec2 uv = vec2( ( xz.x - uRainOccBounds.x ) / uRainOccBounds.z, 1.0 - ( xz.y - uRainOccBounds.y ) / uRainOccBounds.w );
  if ( uRainOccValid < 0.5 || any( lessThan( uv, vec2( 0.0 ) ) ) || any( greaterThan( uv, vec2( 1.0 ) ) ) ) return - 100.0;
  return uGiCovOn < 0.5 ? textureLod( uRainOccMap, uv, 0.0 ).r - 100.0 : textureLod( uGiCovMap, uv, 0.0 ).r;
}
// r5 (reqs#9): a cover counts fully from 30 cm above the receiver (was 15 cm): the 10-20 cm overhang of a stair
// slab no longer cuts the overcast fill off the slab below (black wedges between the hill-stair slabs)
#define GI_COV_H0 0.06
#define GI_COV_H1 0.3
float giCovT( ivec2 p ) { return uGiCovOn < 0.5 ? texelFetch( uRainOccMap, p, 0 ).r - 100.0 : texelFetch( uGiCovMap, p, 0 ).r; }
// 'under cover' indicator at xz for a receiver at height y: per-texel test, bilinearly interpolated (a one-texel
// ramp instead of a hard texel edge)
float giCovInd( vec2 xz, float y ) {
  vec2 uv = vec2( ( xz.x - uRainOccBounds.x ) / uRainOccBounds.z, 1.0 - ( xz.y - uRainOccBounds.y ) / uRainOccBounds.w );
  if ( any( lessThan( uv, vec2( 0.0 ) ) ) || any( greaterThan( uv, vec2( 1.0 ) ) ) ) return 0.0;
  ivec2 S = uGiCovOn < 0.5 ? textureSize( uRainOccMap, 0 ) : textureSize( uGiCovMap, 0 );
  vec2 t = uv * vec2( S ) - 0.5; vec2 f = fract( t ); ivec2 i = ivec2( floor( t ) ), L = S - 1;
  float a = smoothstep( GI_COV_H0, GI_COV_H1, giCovT( clamp( i, ivec2( 0 ), L ) ) - y );
  float b = smoothstep( GI_COV_H0, GI_COV_H1, giCovT( clamp( i + ivec2( 1, 0 ), ivec2( 0 ), L ) ) - y );
  float c = smoothstep( GI_COV_H0, GI_COV_H1, giCovT( clamp( i + ivec2( 0, 1 ), ivec2( 0 ), L ) ) - y );
  float d = smoothstep( GI_COV_H0, GI_COV_H1, giCovT( clamp( i + ivec2( 1, 1 ), ivec2( 0 ), L ) ) - y );
  return mix( mix( a, b, f.x ), mix( c, d, f.x ), f.y );
}
// r5: soft cover fraction at the world point wp (0 open .. 1 under cover), penumbra ~ cover height above wp
float giCovSoft( vec3 wp ) {
  if ( uRainOccValid < 0.5 ) return 0.0;
  if ( uGiCovSoft.w < 0.5 ) return smoothstep( 0.03, 0.15, giCovHeight( wp.xz ) - wp.y );   // pre-r5 rule (A/B)
  float c0 = giCovInd( wp.xz, wp.y );
  // ring at the max radius: highest cover above the receiver nearby, and whether a cover edge is within reach
  float hC = giCovHeight( wp.xz ) - wp.y, mn = c0, mx = c0;
  for ( int k = 0; k < 8; k ++ ) {
    float a = 0.7853982 * float( k );
    float h = giCovHeight( wp.xz + uGiCovSoft.z * vec2( cos( a ), sin( a ) ) ) - wp.y;
    float c = smoothstep( GI_COV_H0, GI_COV_H1, h );
    mn = min( mn, c ); mx = max( mx, c ); hC = max( hC, h );
  }
  if ( mx - mn < 0.002 ) return c0;
  // penumbra: slope x height for eaves (3 m -> 18 cm); low covers (a slab overhang, a bench seat) get a penumbra as
  // wide as they are high, up to 15 cm: sky reaches under them from the open side
  float hP = max( hC, 0.0 );
  float R = clamp( max( uGiCovSoft.x * hP, min( 0.6 * hP, 0.15 ) ), uGiCovSoft.y, uGiCovSoft.z );
  float acc = 0.0;
  for ( int k = 0; k < 16; k ++ ) {
    float r = sqrt( ( float( k ) + 0.5 ) / 16.0 ) * R, a = float( k ) * 2.3999632;
    acc += giCovInd( wp.xz + r * vec2( cos( a ), sin( a ) ), wp.y );
  }
  return acc / 16.0;
}
`;

/** separable 1D min (erode) or max (dilate) filter of radius r over rows [y0, y1) of a w x h field, src -> dst */
function filterRows(src, dst, w, y0, y1, r, isMax) {
  for (let y = y0; y < y1; y++) {
    const o = y * w;
    for (let x = 0; x < w; x++) {
      let v = src[o + x];
      const a = Math.max(0, x - r), b = Math.min(w - 1, x + r);
      if (isMax) { for (let k = a; k <= b; k++) { const s = src[o + k]; if (s > v) v = s; } }
      else { for (let k = a; k <= b; k++) { const s = src[o + k]; if (s < v) v = s; } }
      dst[o + x] = v;
    }
  }
}
function filterCols(src, dst, w, h, y0, y1, r, isMax) {
  for (let y = y0; y < y1; y++) {
    const a = Math.max(0, y - r), b = Math.min(h - 1, y + r), o = y * w;
    for (let x = 0; x < w; x++) {
      let v = src[o + x];
      if (isMax) { for (let k = a; k <= b; k++) { const s = src[k * w + x]; if (s > v) v = s; } }
      else { for (let k = a; k <= b; k++) { const s = src[k * w + x]; if (s < v) v = s; } }
      dst[o + x] = v;
    }
  }
}

export function createCover(ctx, params = null) {
  const empty = new THREE.DataTexture(new Float32Array([-100, 0, 0, 0]), 1, 1, THREE.RGBAFormat, THREE.FloatType);
  empty.needsUpdate = true;
  const soft = params?.get?.('gicovsoft') === '0' ? 0 : 1;
  const uniforms = { uGiCovMap: { value: empty }, uGiCovOn: { value: 0 }, uGiCovSoft: { value: new THREE.Vector4(0.06, 0.03, 0.35, soft) } };
  const st = { built: false, ms: 0, rockTexels: 0, openR: 0 };
  let tex = null;
  return {
    uniforms, st,
    /**
     * build from ctx.rainOcc (call after the scene is built); false = no rocks channel -> keep the full map.
     * r5: async, cut into ~30 ms slices (yieldFn between them): no main-thread task > ~50 ms.
     */
    async build(yieldFn = null) {
      const ro = ctx.rainOcc;
      if (!ro || !ro.heightAt || !ro.rockHeightAt || !ro.width) return false;
      const t0 = performance.now();
      let tS = t0;
      const slice = async () => { if (yieldFn && performance.now() - tS > 30) { await yieldFn(); tS = performance.now(); } };
      const w = ro.width, h = ro.height, b = ro.bounds;
      let data = new Float32Array(w * h);
      let rocks = 0;
      for (let py = 0; py < h; py++) {
        const z = b.minZ + (1 - (py + 0.5) / h) * b.sizeZ;
        for (let px = 0; px < w; px++) {
          const x = b.minX + ((px + 0.5) / w) * b.sizeX;
          const H = ro.heightAt(x, z), R = ro.rockHeightAt(x, z);
          const isRock = R > -99 && R >= H - 0.02;
          if (isRock) rocks++;
          data[py * w + px] = isRock ? -100 : H;
        }
        if ((py & 31) === 0) await slice();
      }
      // r5: opening (erode, then dilate) with a 5 x 5 window: members < ~12 cm leave the cover map
      const r = params?.has?.('gicovopen') ? Math.max(0, parseInt(params.get('gicovopen'), 10) || 0) : 2;
      if (r > 0) {
        const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
        const step = 64;
        for (const [isMax, A, B, C] of [[false, data, tmp, out], [true, out, tmp, data]]) {
          for (let y = 0; y < h; y += step) { filterRows(A, B, w, y, Math.min(h, y + step), r, isMax); await slice(); }
          for (let y = 0; y < h; y += step) { filterCols(B, C, w, h, y, Math.min(h, y + step), r, isMax); await slice(); }
        }
      }
      tex?.dispose();
      tex = new THREE.DataTexture(data, w, h, THREE.RedFormat, THREE.FloatType);
      tex.minFilter = THREE.LinearFilter; tex.magFilter = THREE.LinearFilter;
      tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping; tex.generateMipmaps = false; tex.flipY = false;
      tex.needsUpdate = true;
      uniforms.uGiCovMap.value = tex;
      uniforms.uGiCovOn.value = 1;
      st.built = true; st.rockTexels = rocks; st.openR = r; st.ms = Math.round(performance.now() - t0); st.size = `${w}x${h}`;
      return true;
    },
    dispose() { tex?.dispose(); empty.dispose(); },
  };
}
