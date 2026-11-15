// plants/mat.js — PBR foliage / stem materials with shared patches (ROUND 2).
//  * own quiet wind sway (same maths/uniforms as core/wind.js) that works for InstancedMesh AND for merged
//    ("baked") geometry: merged meshes carry a per-vertex `windPhase` (plant origin) so every plant sways
//    with its own phase although thousands of plants share one draw call
//  * alpha-to-coverage cutouts with mip-level alpha compensation (leaves don't thin out at distance)
//  * optional "bent" normals: no back-face normal flip (card foliage lit as a volume)
//  * underside tint/colour (paler leaf backs, purple water-lily undersides), thin-leaf translucency with a
//    per-material transmission tint (backlit banana glows yellow-green)
//  * rain: clearcoat water film + droplets via the normal map, roughness drops with env wetness
//  * matching shadow casters (depth / distance) and an AO-prepass material (MeshNormalMaterial + the SAME
//    vertex patch + map + alpha test injected — r186's MeshNormalMaterial has no map/alphatest chunks)
//  All plant materials of one kind compile to ONE program (per-material values live in uniforms).
import * as THREE from 'three';

const registry = [];   // materials that track env wetness each frame

const NFB = THREE.ShaderChunk.normal_fragment_begin.replace(
  /#ifdef DOUBLE_SIDED\s*normal \*= faceDirection;\s*#endif/,
  `#ifdef DOUBLE_SIDED
		normal *= mix( faceDirection, 1.0, plBent );
	#endif`);

// ---------------------------------------------------------------------------------------- wind
// r3b: HIERARCHICAL, GUST-DRIVEN wind, coherent across instances. Everything depends only on uTime, uWind, the vertex
// attributes and world position, so temporal's velocity twins (fx/temporal/motion.js: <begin_vertex>..<project_vertex>
// re-run at the previous uTime / uWind) reproduce the previous position exactly -> correct TAA motion vectors.
//  0. gust field: travelling gust fronts that move DOWNWIND across the garden (~25 m wavelength, a few m/s), modulated
//     by a slower envelope and by the engine's global gust (uWind.w): neighbouring plants lean together, then recover
//  1. trunk / whole plant: lean with the local gust + slow sway (windWeight = height lever of the plant)
//  2. branches: secondary motion whose phase comes from the object-space position (~0.4 m coherence), so a twig and
//     all its leaves move together while different branches move independently
//  3. leaves: flutter about the petiole (true leaves carry plLeaf: phase + lever) along the leaf normal; drops riding a
//     leaf tip use the same phase / lever along world up; card foliage keeps the old position-hashed flutter
const WIND_PARS = /* glsl */`
uniform vec3 plCam;           // fix2 LOD: main camera (world)
uniform vec4 plLod;           // x metres per pixel per metre, y P0 (px), z fMin, w enable
uniform vec4 plLod2;          // x secondary-pass P0 factor, y secondary-pass keep cap
uniform float plCull;         // > 0: riders (water beads) shrink away over plCull - 1.5 .. plCull m instead of thinning
attribute vec4 plPiv;         // offset to the leaf pivot (0.5 m / 32767 units), w = len (2 mm units) x 128 + rank x 128
float plLodSc = 1.0;
uniform float uTime;
uniform vec4 uWind;           // dir.x, dir.z, strength, gust
uniform vec4 plWindP;         // x branch amplitude (m), y trunk amplitude, z card flutter (m), w frequency
uniform vec4 plLeafP;         // x leaf flutter (rad at full gust), y leaf flutter frequency, z gust contrast, w unused
attribute float windWeight;
attribute vec2 plLeaf;
#ifndef USE_INSTANCING
attribute float windPhase;    // merged geometry: per-plant phase (from the plant's origin)
#endif
float plGust( vec2 wp, float t ) {
  vec2 d = uWind.xy; float L = length( d ); d = L > 1e-4 ? d / L : vec2( 1.0, 0.0 );
  float a = dot( wp, d ), c = dot( wp, vec2( - d.y, d.x ) );
  float front = 0.5 + 0.5 * sin( a * 0.26 - t * 0.95 + 0.9 * sin( c * 0.11 + t * 0.13 ) );
  float env = 0.55 + 0.45 * sin( a * 0.07 - t * 0.29 + 1.3 + c * 0.05 );
  return clamp( front * front * env * ( 0.6 + 0.4 * uWind.w ) * 1.6, 0.0, 1.0 );
}
vec3 plWindOffset( vec3 objPos, vec3 wNrm, vec3 wPos, float phase, float w ) {
  float t = uTime * plWindP.w;
  float G = plGust( wPos.xz, uTime );
  float s = uWind.z * ( 0.5 + 0.3 * uWind.w + plLeafP.z * G );
  vec3 wd = vec3( uWind.x, 0.0, uWind.y );
  // 1. whole plant
  float sway = sin( t * 0.9 + phase ) * 0.45 + sin( t * 1.7 + phase * 1.9 ) * 0.22 + sin( t * 0.37 + phase * 0.5 ) * 0.33;
  vec3 off = wd * ( 0.3 + 0.55 * G + sway ) * s * plWindP.y * w;
  // 2. branches (coherent over ~0.4 m of the plant)
  float bph = dot( objPos, vec3( 2.3, 1.7, 2.9 ) ) + phase * 2.0;
  float br = sin( t * 2.1 + bph ) * 0.6 + sin( t * 3.4 + bph * 1.37 + 0.7 ) * 0.4;
  vec3 bd = vec3( uWind.x + 0.45 * sin( bph * 1.3 ), 0.3 * cos( bph ), uWind.y + 0.45 * cos( bph * 0.9 ) );
  off += bd * br * plWindP.x * w * s * ( 0.35 + 0.65 * G );
  // 3. leaves
  if ( plLeaf.x > 0.5 ) {
    float lp = fract( plLeaf.x ) * 6.2832;
    float tl = uTime * plLeafP.y;
    float fl = sin( tl + lp + bph * 0.3 ) * 0.65 + sin( tl * 1.73 + lp * 2.3 ) * 0.35;
    vec3 fd = plLeaf.x < 2.0 ? wNrm : vec3( 0.0, 1.0, 0.0 );
    off += fd * ( fl * plLeaf.y * plLodSc * plLeafP.x * s * ( 0.3 + 0.7 * G ) * 3.0 );
  } else {
    float fl = sin( t * 6.3 + objPos.x * 7.0 + objPos.z * 5.0 + phase * 3.0 ) * cos( t * 4.1 + objPos.y * 6.0 );
    off += vec3( fl, fl * 0.6, - fl * 0.8 ) * plWindP.z * w * s;
  }
  off.y -= length( off.xz ) * 0.15;
  return off;
}`;
const WIND_BODY = /* glsl */`
  #include <begin_vertex>
  {
    #ifdef USE_INSTANCING
      mat4 _mm = modelMatrix * instanceMatrix;
      vec3 _base = ( _mm * vec4( 0.0, 0.0, 0.0, 1.0 ) ).xyz;
      float _ph = dot( _base.xz, vec2( 0.13, 0.17 ) );
    #else
      mat4 _mm = modelMatrix;
      float _ph = windPhase;
    #endif
    mat3 _m3 = mat3( _mm );
    // fix2 (H1 perf) per-leaf LOD, same in every pass (beauty / prepass / velocity / shadows), distance to the MAIN camera:
    // sub-pixel thinning like the trees (keep f = (px / P0)^2 >= fMin of the leaves by rank, survivors grow 1 / sqrt(f)
    // about their base: crown coverage constant), the trees' 1600 / d^2 background rule, and shadow / reflection passes
    // (their camera is not the main one) keep at most plLod2.y. Rank-stable, continuous (no dither / per-frame noise).
    {
      float _lu = floor( plPiv.w / 128.0 + 0.001 );
      if ( plLod.w > 0.5 && _lu > 0.5 ) {
        vec3 _pv = transformed + plPiv.xyz * ( 0.5 / 32767.0 );
        float _d = max( distance( plCam, ( _mm * vec4( _pv, 1.0 ) ).xyz ), 0.05 );
        float _sc = 1.0;
        if ( plCull > 0.0 ) _sc = 1.0 - smoothstep( plCull - 1.5, plCull, _d );
        else {
          bool _sec = distance( cameraPosition, plCam ) > 0.5;
          float _px = _lu * 0.002 / ( _d * plLod.x );
          float _p0 = _sec ? plLod.y * plLod2.x : plLod.y;
          float _f = clamp( _px * _px / ( _p0 * _p0 ), plLod.z, 1.0 );
          _f = min( _f, clamp( 1600.0 / ( _d * _d ), 0.3, 1.0 ) );
          if ( _sec ) _f = min( _f, mix( 1.0, plLod2.y, smoothstep( 8.0, 20.0, _d ) ) );   // near leaves keep their shadow
          float _rk = ( plPiv.w - _lu * 128.0 + 0.5 ) / 128.0;
          _sc = _f < 0.999 ? inversesqrt( _f ) * ( 1.0 - smoothstep( _f, _f + 0.05, _rk ) ) : 1.0;
        }
        transformed = _pv + ( transformed - _pv ) * _sc;
        plLodSc = _sc;
      }
    }
    vec3 _wp = ( _mm * vec4( transformed, 1.0 ) ).xyz;
    vec3 _wn = normalize( _m3 * normal );
    vec3 _off = plWindOffset( transformed, _wn, _wp, _ph, windWeight );
    transformed += inverse( _m3 ) * _off;
  }`;
/**
 * fix2 (H1 perf): shared LOD uniforms of every plant program (plants.js updates them once per frame from the main camera).
 * plLod: x metres per pixel per metre of distance, y P0 = 6 px (leaves shorter than that on screen thin out), z fMin 0.3,
 * w 1 = on (?plThin=0 off); plLod2: x 2.2 (shadow / reflection passes thin out earlier), y 0.42 (beyond 20 m from the
 * main camera they keep <= 42 %; within 8 m every leaf still casts).
 */
export const PL_LOD = {
  plCam: { value: new THREE.Vector3(0, 30, 30) },
  plLod: { value: new THREE.Vector4(0.0005, 6, 0.3, 1) },
  plLod2: { value: new THREE.Vector4(2.2, 0.42, 0, 0) },
};
function windPatch(sh, ctx, uni) {
  sh.uniforms.plCam = PL_LOD.plCam; sh.uniforms.plLod = PL_LOD.plLod; sh.uniforms.plLod2 = PL_LOD.plLod2;
  sh.uniforms.plCull = uni.plCull || { value: 0 };
  sh.uniforms.uTime = ctx.env.uniforms.uTime;
  sh.uniforms.uWind = ctx.env.uniforms.uWind;
  sh.uniforms.plWindP = uni.plWindP;
  sh.uniforms.plLeafP = uni.plLeafP;
  sh.vertexShader = sh.vertexShader
    .replace('#include <common>', '#include <common>\n' + WIND_PARS)
    .replace('#include <begin_vertex>', WIND_BODY);
}
const ALPHA_MIP = /* glsl */`
#ifdef USE_MAP
  { vec2 tsz = vec2( textureSize( map, 0 ) ); vec2 ddx = dFdx( vMapUv * tsz ), ddy = dFdy( vMapUv * tsz );
    float lod = max( 0.0, 0.5 * log2( max( dot( ddx, ddx ), dot( ddy, ddy ) ) ) );
    diffuseColor.a *= 1.0 + lod * plAlphaMip; }
#endif`;

// r3: no module copy of the null distance shader any more: meshes tagged `noPointShadow` get the core
// NULL_DISTANCE (src/main.js, which writes an output) when they carry no customDistanceMaterial.

/** shadow caster / prepass variants that run the same vertex patch */
function variants(ctx, m, uni, hasMap) {
  const mk = (Klass, extra, key) => {
    const v = new Klass({ ...extra, side: m.side });
    if (hasMap) { v.map = m.map; v.alphaTest = m.alphaTest; }
    v.onBeforeCompile = (sh) => {
      windPatch(sh, ctx, uni);
      sh.uniforms.plAlphaMip = uni.plAlphaMip;
      sh.fragmentShader = sh.fragmentShader.replace('void main() {', 'uniform float plAlphaMip;\nvoid main() {');
      if (Klass === THREE.MeshNormalMaterial) {
        // r186 MeshNormalMaterial has no map / alphatest chunks: inject them (prepass must cut out the cards)
        // r3b: + the moss carpet's coverage erosion (plMoss = 1 on the moss material only; same program for all plants)
        sh.uniforms.plMoss = uni.plMoss;
        sh.vertexShader = sh.vertexShader
          .replace('#include <common>', '#include <common>\nattribute vec2 mossA;\nvarying vec2 vMossA;')
          .replace('#include <begin_vertex>', '#include <begin_vertex>\nvMossA = mossA;');
        sh.fragmentShader = sh.fragmentShader
          .replace('#include <uv_pars_fragment>', '#include <uv_pars_fragment>\n#include <map_pars_fragment>\n#include <alphatest_pars_fragment>\nuniform float plMoss;\nvarying vec2 vMossA;')
          .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
  #include <map_fragment>
  ${ALPHA_MIP}
  if ( plMoss > 0.5 ) diffuseColor.a = clamp( ( diffuseColor.a - vMossA.y - ( 1.0 - vMossA.x ) * 0.95 ) * 14.0 + 0.5, 0.0, 1.0 );
  #include <alphatest_fragment>`);
      } else {
        sh.fragmentShader = sh.fragmentShader.replace('#include <map_fragment>', '#include <map_fragment>\n' + ALPHA_MIP);
      }
    };
    v.customProgramCacheKey = () => key + (hasMap ? 'M' : '');
    return v;
  };
  m.userData.plDepth = mk(THREE.MeshDepthMaterial, { depthPacking: THREE.RGBADepthPacking }, 'pl3dep');
  m.userData.plDistance = mk(THREE.MeshDistanceMaterial, {}, 'pl3dist');
  const pre = mk(THREE.MeshNormalMaterial, {}, 'pl3pre');
  pre.blending = THREE.NoBlending;
  m.userData.plPrepass = pre;
}

/**
 * o: { map, normalMap, normalScale, roughness, color, alphaTest, side, bent (0..1), under [r,g,b], underCol [r,g,b],
 *      underMix, transl, translTint [r,g,b], clearcoat (number, keep >0 so all leaves share one program), ccRough,
 *      wet (0..1 how much rain affects it), wind:{amp,flutter,freq} (always patched; null => amp 0),
 *      name, envMapIntensity, alphaMip, sheen (moss only) }
 */
export function plantMaterial(ctx, o = {}) {
  const hasMap = !!o.map;
  const aT = o.alphaTest ?? (hasMap ? 0.42 : 0);
  const sheen = o.sheen ?? 0;
  const m = new THREE.MeshPhysicalMaterial({
    name: o.name || 'plant',
    color: o.color ?? 0xffffff,
    map: o.map || null,
    normalMap: o.normalMap || null,
    normalScale: new THREE.Vector2(o.normalScale ?? 0.7, o.normalScale ?? 0.7),
    roughness: o.roughness ?? 0.55,
    metalness: 0,
    side: o.side ?? THREE.DoubleSide,
    alphaTest: aT,
    alphaToCoverage: aT > 0,
    vertexColors: true,
    clearcoat: o.clearcoat ?? 0.3,
    clearcoatRoughness: o.ccRough ?? 0.22,
    clearcoatNormalMap: o.normalMap || null,
    clearcoatNormalScale: new THREE.Vector2(o.ccNormalScale ?? 1.0, o.ccNormalScale ?? 1.0),
    ior: o.ior ?? 1.42,
    specularIntensity: o.specular ?? 0.6,
    envMapIntensity: o.envMapIntensity ?? 1.0,
    sheen,
    sheenRoughness: o.sheenRoughness ?? 0.6,
    sheenColor: new THREE.Color(...(o.sheenColor || [0.6, 0.65, 0.6])),
  });
  const U = ctx.env.uniforms;
  const w = o.wind || { amp: 0, flutter: 0, freq: 1 };
  const uni = {
    plBent: { value: o.bent ?? 0 },
    plUnder: { value: new THREE.Vector3(...(o.under || [0.85, 0.9, 0.82])) },
    plUnderCol: { value: new THREE.Vector3(...(o.underCol || [0.3, 0.12, 0.2])) },
    plUnderMix: { value: o.underMix ?? 0 },
    plTransl: { value: o.transl ?? 0.3 },
    plTranslTint: { value: new THREE.Vector3(...(o.translTint || [1, 1, 1])) },
    plWetAmt: { value: o.wet ?? 1 },
    plAlphaMip: { value: o.alphaMip ?? 0.22 },
    // r3: wet foliage never goes below this roughness (no bloomed star glints at dusk) and its specular is
    //     multiplied by the leaf self-occlusion baked into the vertex colour (inner crown leaves stay matte)
    plRoughMin: { value: o.roughMin ?? 0.35 },
    plSpecOcc: { value: o.specOcc ?? 0.6 },
    // r3b: x = branch amplitude (m), y trunk amplitude, z card flutter (m), w frequency
    plWindP: { value: new THREE.Vector4(w.branch ?? (w.amp ?? 0.1) * 0.2, w.amp ?? 0.1, w.flutter ?? 0.02, w.freq ?? 1) },
    // r3b: true-leaf flutter: x amplitude (rad at full gust), y angular frequency, z gust contrast (0 = no gust field)
    plLeafP: { value: new THREE.Vector4(w.leaf ?? 0.2, w.leafFreq ?? 7.5, w.gust ?? 0.55, 0) },
    plWetDark: { value: o.wetDark ?? 0.16 },
    plMoss: { value: 0 },
    // r5: surface channel in normalMap.a (makeAtlas opts.rough; 0.5 = neutral): < 0.5 wet film streak (glossier, darker
    //     when wet, more clearcoat), > 0.5 drier / matte (rougher, less film). 0 = ignore (every other plant material).
    plRoughTex: { value: o.roughTex ?? 0 },
    // r6: 0..1 fades the roughTex film streaks / wet darkening on the leaf BACK (rain wets the upper face; the banana
    //     underside showed the top's film streaks as dark dashes). 0 = unchanged (every material but the banana blades).
    plBackDry: { value: o.backDry ?? 0 },
    // fix1 (banana underside, verifier I10): x vein darkening of the BACK face from the normal map relief (backlit
    //     lamina glows between darker veins), y back-face satin (rougher, less clearcoat), z sheen only on the back face
    //     (waxy bloom of the underside). All 0 = unchanged (every material but the banana blades).
    plBackK: { value: new THREE.Vector3(...(o.backK || [0, 0, 0])) },
    // fix2 (banana underside, verifier I10 'one uniform lime sheet'): 0..1 weight of the per-vertex lamina thickness
    //     (plLeaf.y on banana blades) and the vein mask on the transmitted light: thin lamina between the veins glows,
    //     the midrib, the margin band and the veins hold light back. 0 = unchanged (every material but the banana blades).
    plThickK: { value: o.thickK ?? 0 },
    // r7 (R1a, verifier I10 'white vein glint dashes = scratched vinyl'): 0..1 how much the roughTex wet-film streaks add
    //     GLOSS (lower roughness + more clear coat). 1 = unchanged (every material but the banana blades); banana 0 = the
    //     film only darkens the wet leaf (matte), the dry vein ridges stay rougher.
    plFilm: { value: o.film ?? 1 },
    // r7 fix1 (verifier r7v_rt R1: a pale grey-green 1-2 px RIM down the silhouette of the half-unrolled banana scroll,
    //     +30..46 over the local median): the back-face sheen (Charlie, a velvet lobe) peaks where the surface turns
    //     edge-on, so every rolled / curled leaf back drew a bright outline. 0..1 fades the sheen out toward grazing view
    //     (|N.V| < ~0.45): the waxy bloom stays a soft face-on tint, no silhouette rim. 0 = unchanged (all but the banana).
    plSheenFade: { value: o.sheenFade ?? 0 },
    plCull: { value: o.cull ?? 0 },   // fix2: riders (beads) vanish beyond this distance (m); 0 = leaf thinning instead
    plSunDir: U.uSunDir, plDay: U.uDay, plWet: U.uWetness, plRain: U.uRain,
    plSkyZ: U.uSkyZenith, plSkyH: U.uSkyHorizon,
  };
  m.userData.plUniforms = uni;
  // r3 hints for gi / photo mode: the transmitted light added to the emissive is a real-time trick
  m.userData.nonPhysicalEmissive = true;
  m.userData.translucency = Math.min(1, (o.transl ?? 0.3) * 1.2);
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, uni);
    windPatch(sh, ctx, uni);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>' + String.fromCharCode(10) + 'varying vec2 vPlTh;')
      .replace('#include <color_vertex>', '#include <color_vertex>' + String.fromCharCode(10) + '  vPlTh = plLeaf.yx * vec2( 1.0, 2.2222 );');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
varying vec2 vPlTh;
uniform float plThickK;
uniform float plBent, plTransl, plWetAmt, plAlphaMip, plDay, plWet, plRain, plUnderMix, plRoughMin, plSpecOcc, plWetDark, plRoughTex, plBackDry, plFilm, plSheenFade;
uniform vec3 plUnder, plUnderCol, plTranslTint, plSunDir, plSkyZ, plSkyH, plBackK;`)
      .replace('#include <map_fragment>', '#include <map_fragment>\n' + ALPHA_MIP)
      // r3b: a water film darkens the leaf (less diffuse scattering out of the wetted surface)
      .replace('#include <color_fragment>', `#include <color_fragment>
  float plTh = clamp( vPlTh.x, 0.0, 1.0 ), plTw = 1.0;   // fix2 (banana): x lamina thickness, y sky visibility
  float plK = 1.0, plS = 0.0;
  float plBackF0 = gl_FrontFacing ? 0.0 : 1.0;
  float plBD = plBackDry * plBackF0;
  #ifdef USE_NORMALMAP
    if ( plRoughTex > 0.0 ) {
      plK = mix( 1.0, 2.0 * texture2D( normalMap, vNormalMapUv ).a, plRoughTex );
      plS = clamp( 1.0 - plK, 0.0, 1.0 ) * 2.0;
      plK = mix( plK, 1.0, plBD ); plS *= 1.0 - plBD;
    }
  #endif
  diffuseColor.rgb *= 1.0 - plWetDark * clamp( plWet * plWetAmt, 0.0, 1.0 ) * ( 1.0 + 0.8 * plS ) * ( 1.0 - 0.6 * plBD );`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
  float plKr = mix( max( plK, 1.0 ), plK, plFilm );   // r7: plFilm 0 -> the film streaks add no gloss
  roughnessFactor = min( 1.0, max( mix( roughnessFactor * plKr, roughnessFactor * plKr * 0.55, clamp( plWet * plWetAmt, 0.0, 1.0 ) ), plRoughMin ) );
  roughnessFactor = mix( roughnessFactor, max( roughnessFactor, 0.74 ), plBackK.y * plBackF0 );`)
      .replace('#include <lights_physical_fragment>', `#include <lights_physical_fragment>
  if ( plThickK > 0.0 ) {   // fix2: transmission x lamina thickness x veins (banana)
    float plVn = 0.0;
    #ifdef USE_NORMALMAP
      plVn = smoothstep( 0.05, 0.32, length( texture2D( normalMap, vNormalMapUv ).xy * 2.0 - 1.0 ) );
    #endif
    float plVis = clamp( vPlTh.y, 0.2, 1.0 );
    // capped at 1.3: thin lamina never becomes a hotter glint than before (r6_wet FYI: green glints at the banana top)
    plTw = mix( 1.0, min( mix( 1.6, 0.16, plTh ) * ( 1.0 - 0.55 * plVn ) * plVis * plVis * 1.15, 1.3 ), plThickK );
    #ifdef MLIB_SSS
      mlSssT *= plTw;
    #endif
  }
  #ifdef USE_CLEARCOAT
    material.clearcoat = clamp( material.clearcoat * mix( 1.0, max( 0.0, 0.35 + 1.4 * plS * plFilm - 1.2 * max( plK - 1.0, 0.0 ) ), plRoughTex ), 0.0, 1.0 );
    material.clearcoat *= 1.0 - 0.8 * plBackK.y * plBackF0;
  #endif
  #ifdef USE_SHEEN
    material.sheenColor *= mix( 1.0, plBackF0, plBackK.z );
    material.sheenColor *= 1.0 - plSheenFade * ( 1.0 - smoothstep( 0.06, 0.45, dot( normal, normalize( vViewPosition ) ) ) );   // r7 fix1: no grazing rim
  #endif`)
      .replace('#include <normal_fragment_begin>', NFB + `
  {
    float plBackF = 1.0 - step( 0.0, faceDirection );
    diffuseColor.rgb *= mix( vec3( 1.0 ), plUnder, plBackF );
    diffuseColor.rgb *= mix( vec3( 1.0 ), mix( vec3( 1.05, 1.06, 1.0 ), vec3( 0.84, 0.86, 0.8 ), plTh ), plThickK * plBackF );
    #ifdef USE_NORMALMAP
      if ( plBackK.x > 0.0 ) {
        vec2 plNt = texture2D( normalMap, vNormalMapUv ).xy * 2.0 - 1.0;
        diffuseColor.rgb *= 1.0 - plBackK.x * plBackF * smoothstep( 0.05, 0.32, length( plNt ) );
      }
    #endif
    diffuseColor.rgb = mix( diffuseColor.rgb, plUnderCol * clamp( 0.4 + 6.0 * dot( diffuseColor.rgb, vec3( 0.333 ) ), 0.4, 1.6 ), plBackF * plUnderMix );
  }`)
      .replace('#include <aomap_fragment>', `#include <aomap_fragment>
  // specular self-occlusion from the baked vertex-colour AO (0.6..1 inside crowns)
  float plLu = dot( vColor.rgb, vec3( 0.3333 ) );
  float plAOv = clamp( ( plLu - 0.5 ) / 0.45, 0.12, 1.0 );
  {
    float plSO = mix( 1.0, plAOv * plAOv, plSpecOcc );
    reflectedLight.directSpecular *= plSO; reflectedLight.indirectSpecular *= plSO;
    #ifdef USE_CLEARCOAT
      clearcoatSpecularDirect *= plSO; clearcoatSpecularIndirect *= plSO;
    #endif
  }
  {
    vec3 plV = normalize( vViewPosition );
    vec3 plL = normalize( ( viewMatrix * vec4( plSunDir, 0.0 ) ).xyz );
    float plBack = pow( clamp( dot( -plV, plL ), 0.0, 1.0 ), 4.0 );
    vec3 plSky = mix( plSkyH, plSkyZ, 0.6 );
    // skylight is transmitted only where we see a leaf from below: camera-facing face normal (works with bent normals)
    vec3 plNF = normalize( cross( dFdx( vViewPosition ), dFdy( vViewPosition ) ) );
    float plUp = ( vec4( plNF, 0.0 ) * viewMatrix ).y;
    float plSkyT = mix( 0.12, 1.0, smoothstep( 0.15, -0.6, plUp ) );
    vec3 plT = diffuseColor.rgb * plTranslTint * plTransl * ( plSky * 0.6 * plSkyT + vec3( 1.0, 0.94, 0.8 ) * plBack * 0.9 * plDay );
    totalEmissiveRadiance += plT * ( 1.0 - 0.35 * step( 0.0, faceDirection ) * plBent ) * mix( 1.0, plAOv, 0.75 ) * plTw;
  }`);
  };
  m.customProgramCacheKey = () => 'plm6' + (hasMap ? 'M' : '') + (sheen > 0 ? 'S' : '');
  // r3b: physically based thin-sheet translucency from the material library (direct sun / moon / lamps from behind
  // with a forward-scatter lobe + the sky / gi probes behind the sheet). EVERY plant material gets the same config
  // (strength is a per-material uniform: water beads 0, culms ~0.05), so the module keeps one program per kind.
  // The old emissive back-light trick is kept only as a small residual (plTranslResid). A/B: ?plsss=0
  const useSss = o.sss !== false && ctx.params?.get?.('plsss') !== '0' && typeof ctx.mats?.upgrade === 'function';
  if (useSss) {
    const tr = o.transl ?? 0.3;
    // transmittance = albedo x colour x strength: a 7 % green leaf albedo needs ~1.4-1.8 to glow like a real backlit leaf
    const sss = { mode: 'sheet', color: 0xcef088, strength: Math.min(1.6, tr * 3.3), forward: 0.6, power: 5, ...(o.sss || {}) };
    try {
      ctx.mats.upgrade(m, { sss });
      uni.plTransl.value = tr * (o.translResid ?? 0.18);
      m.userData.plSss = sss;
      m.userData.translucency = Math.min(1, sss.strength * 0.6);
    } catch (e) { console.warn('[plants] sss upgrade failed', e); }
  }
  variants(ctx, m, uni, hasMap);
  m.userData.ccBase = m.clearcoat; registry.push(m);
  return m;
}

/** Per-frame: clearcoat water film follows wetness. Call once from the module. */
export function installWetUpdater(ctx) {
  ctx.onUpdate((dt, t, env) => {
    const w = env.wetness ?? 1, r = env.rain ?? 0.5;
    for (const m of registry) {
      const amt = m.userData.plUniforms.plWetAmt.value;
      m.clearcoat = Math.max(0.02, m.userData.ccBase * (0.25 + 0.75 * w) * (0.85 + 0.15 * r) * (0.3 + 0.7 * amt));
    }
  });
}

/**
 * Mesh helper: no rain shelter, AO-correct prepass material, swaying shadow casters.
 * opts: castShadow, receiveShadow, prepass (false => hidden from the AO prepass), pointShadow (false => sun only),
 *       reflect (false => skipped by the planar reflections)
 */
export function prepMesh(ctx, mesh, { castShadow = true, receiveShadow = true, prepass = true, pointShadow = true, reflect = true } = {}) {
  const m = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
  const flags = { noRainOcc: true };
  if (!prepass) flags.foliage = true;
  if (!castShadow) flags.noCastShadow = true;
  if (!receiveShadow) flags.noReceiveShadow = true;
  if (!pointShadow) flags.noPointShadow = true;
  if (!reflect) flags.noReflect = true;
  ctx.tag(mesh, flags);
  if (prepass && m.userData.plPrepass) mesh.userData.prepassMaterial = m.userData.plPrepass;
  if (m.userData.plDepth) {
    mesh.customDepthMaterial = m.userData.plDepth;
    if (pointShadow) mesh.customDistanceMaterial = m.userData.plDistance;
  }
  return mesh;
}
