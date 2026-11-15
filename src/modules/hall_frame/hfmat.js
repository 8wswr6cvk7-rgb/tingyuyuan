// hall_frame — ONE custom shader family for every non-library surface of the hall (fired-clay roof tiles,
// ridge & coping tiles, 望砖, 砖细, grey brick 勒脚, granite 鼓磴/磉石, wrought iron).
// All of them are drawn as InstancedMesh (merged parts as count-1 instances), share the same
// onBeforeCompile code and cache key, and differ only in textures/uniforms -> a single program
// (plus its shadow / prepass variants) for all of them.
//
// Per-instance attribute aTile = (kind, moss, soot, seed); per-vertex aLoc = (across 0..1, along 0..1) for tiles,
// (unused, moss mask) for masonry. Kinds:
//   0 pan 底瓦  1 cover 盖瓦  2 滴水  3 花边  4 ridge/coping tiles  8 望砖  9 masonry (brick/stone/砖细)  10 iron
import * as THREE from 'three';

export const KIND = { pan: 0, cover: 1, dishui: 2, huabian: 3, ridge: 4, wz: 8, masonry: 9, iron: 10, leaf: 11 };

const VERT_PARS = /* glsl */`
attribute vec4 aTile;
attribute vec2 aLoc;
varying vec4 vHfTile;
varying vec2 vHfLoc;
varying vec3 vHfW;
varying vec3 vHfUp;
varying float vHfUpW;
`;
const VERT_UV = /* glsl */`
{
  vec2 hfOff = fract( aTile.w * vec2( 0.6180339, 0.4142136 ) ) * vec2( 7.0, 5.0 );
  #ifdef USE_MAP
  vMapUv += hfOff;
  #endif
  #ifdef USE_NORMALMAP
  vNormalMapUv += hfOff;
  #endif
  #ifdef USE_ROUGHNESSMAP
  vRoughnessMapUv += hfOff;
  #endif
}
`;
const VERT_MAIN = /* glsl */`
{
  vec4 hfWp = vec4( transformed, 1.0 );
  vec3 hfU = vec3( 0.0, 1.0, 0.0 );
  #ifdef USE_INSTANCING
  hfWp = instanceMatrix * hfWp;
  hfU = mat3( instanceMatrix ) * hfU;
  #endif
  hfWp = modelMatrix * hfWp;
  vHfW = hfWp.xyz;
  // view-space "bed normal" of roof pieces (tiles are lit by point lights only from above their bed)
  vHfUp = aTile.x < 5.5 ? normalize( mat3( viewMatrix ) * ( mat3( modelMatrix ) * hfU ) ) : vec3( 0.0 );
  vHfTile = aTile;
  vHfLoc = aLoc;
  // r3: world-space facing of the surface (tile undersides seen from the porch must not grow moss / lichen)
  vec3 hfNo = objectNormal;
  #ifdef USE_INSTANCING
  hfNo = mat3( instanceMatrix ) * hfNo;
  #endif
  vHfUpW = normalize( mat3( modelMatrix ) * hfNo ).y;
}
`;
const FRAG_PARS = /* glsl */`
uniform sampler2D uHfNoise;
uniform float uHfWet;
varying float vHfUpW;
varying vec4 vHfTile;
varying vec2 vHfLoc;
varying vec3 vHfW;
varying vec3 vHfUp;
float hfNz( vec2 p ) { return texture2D( uHfNoise, p ).g; }
float hfFbm( vec2 p ) { vec4 t = texture2D( uHfNoise, p ); return dot( t, vec4( 0.45, 0.28, 0.17, 0.10 ) ); }
`;
// after <color_fragment>: weathering on top of the albedo (vertex / instance colour already applied)
const FRAG_COLOR = /* glsl */`
float hfRough = 0.0;
float hfCrown = 0.0;
{
  float kind = vHfTile.x;
  vec3 wp = vHfW;
  if ( kind < 5.5 ) {
    // ---------------------------------------------------------------- fired-clay roof pieces
    float across = abs( vHfLoc.x - 0.5 ) * 2.0;            // 0 centre .. 1 edge
    float along = vHfLoc.y;                                // 0 upper end .. 1 lower (exposed) end
    float isPan = ( kind < 0.5 || ( kind > 1.5 && kind < 2.5 ) ) ? 1.0 : 0.0;
    float isCov = ( kind > 0.5 && kind < 1.5 ) || ( kind > 2.5 && kind < 3.5 ) ? 1.0 : 0.0;
    // where debris and water collect: pan troughs, cover flanks, and the band just below the tile above
    float trough = isPan * ( 1.0 - smoothstep( 0.2, 0.75, across ) ) + isCov * smoothstep( 0.45, 0.98, across ) + ( 1.0 - isPan - isCov ) * 0.5;
    float lap = smoothstep( 0.52, 0.66, along ) * ( 1.0 - 0.6 * smoothstep( 0.8, 1.0, along ) );
    vec2 wq = vec2( wp.x + wp.y * 0.37, wp.z - wp.y * 0.61 );       // world coords that also vary on steep faces
    vec4 nA = texture2D( uHfNoise, wq * vec2( 0.11, 0.13 ) );        // large patches, continuous across tiles
    vec2 tu = vMapUv;                                                 // tile-local (per-tile offset) for small features
    vec4 nB = texture2D( uHfNoise, tu * 0.9 );
    vec4 nD = texture2D( uHfNoise, tu * 2.1 + 0.37 );
    float mossAmt = vHfTile.y * ( 0.25 + 0.75 * trough ) * ( 0.45 + 0.75 * lap );
    float moss = smoothstep( 0.30, 0.62, mossAmt * ( 0.55 + 0.9 * nA.g ) + 0.22 * ( nB.a - 0.5 ) + 0.12 * ( nD.b - 0.5 ) );
    // r3: growth only on surfaces that face the sky; undersides (seen from the porch) get damp grime instead
    float up = smoothstep( - 0.1, 0.45, vHfUpW );
    moss *= up;
    vec3 mossC = mix( vec3( 0.07, 0.095, 0.035 ), vec3( 0.15, 0.18, 0.075 ), nD.g );
    mossC = mix( mossC, vec3( 0.16, 0.155, 0.12 ), smoothstep( 0.6, 0.9, nA.r ) * 0.5 );   // dried, grey-brown patches
    // lichen: large-scale masks (north slope, eave, ridge foot carry high per-tile 'moss'), sparse mid-slope south;
    // pale grey-green, low saturation rosettes, mostly on cover crowns
    // r5 (arch#7): clustered colonies instead of an even speckle: a few large world-space patches (1-3 m) where the tile
    // factor allows (ridge foot, north slope, verges); inside a colony the rosettes merge into crusts, outside none
    vec4 nC = texture2D( uHfNoise, wq * 0.07 + 0.41 );
    float lcol = smoothstep( 0.58, 0.76, nC.r * 0.65 + nC.g * 0.35 ) * clamp( vHfTile.y * 1.8 - 0.1, 0.0, 1.0 );
    float ros = smoothstep( 0.64 - 0.22 * lcol, 0.70 - 0.22 * lcol, nD.a * 0.62 + nB.g * 0.48 );
    float lich = lcol * ros * ( 1.0 - moss ) * ( isCov > 0.5 ? ( 1.0 - 0.7 * across ) : 0.55 ) * ( kind > 3.5 ? 0.4 : 1.0 ) * up;
    vec3 lichC = mix( vec3( 0.42, 0.435, 0.40 ), vec3( 0.44, 0.42, 0.36 ), step( 0.75, fract( vHfTile.w * 0.311 ) ) );
    // soot / rain streaks running down the slope (narrow across, long along the fall line)
    float st = texture2D( uHfNoise, vec2( wp.x * 1.7 + nA.r * 0.05, ( wp.z - wp.y * 0.5 ) * 0.05 ) ).b;
    float st2 = texture2D( uHfNoise, vec2( wp.x * 0.43, ( wp.z - wp.y * 0.5 ) * 0.022 ) ).g;
    float streak = smoothstep( 0.5, 0.85, st * 0.75 + st2 * 0.45 ) * vHfTile.z * mix( 0.35, 1.0, up );
    // shadowed crevice under the tile above (darker, dirtier), lighter worn crowns
    float under = ( 1.0 - smoothstep( 0.0, 0.1, along - 0.6 ) ) * smoothstep( 0.5, 0.6, along ) * ( 1.0 - isCov * 0.5 );
    // r3: 2-6 m value drift over the whole roof field (old roofs are never one grey)
    float drift = texture2D( uHfNoise, wq * 0.035 + 0.17 ).r * 0.6 + texture2D( uHfNoise, wq * 0.06 + 0.53 ).r * 0.4;
    vec3 c = diffuseColor.rgb;
    c *= 0.76 + 0.48 * smoothstep( 0.2, 0.8, drift );                   // r5: +-20-24 % in broad, soft 2-6 m patches
    c *= 1.0 - 0.45 * streak;
    c *= 1.0 - 0.18 * under * ( 0.5 + 0.5 * nB.g );
    c *= 1.0 + 0.10 * isCov * ( 1.0 - across ) * ( 1.0 - moss );
    c *= 1.0 - 0.14 * ( 1.0 - up );                                    // damp, sooty undersides
    c = mix( c, lichC, lich * 0.6 );
    c = mix( c, mossC, moss );
    diffuseColor.rgb = c;
    // r5 (art#24): pans hold the run-off (a touch glossier), covers dry first (a touch rougher)
    hfRough = moss * 0.35 + lich * 0.15 + streak * 0.05 - 0.1 * isPan * ( 1.0 - moss ) + 0.05 * isCov;
    // wet cover crowns: a thin sky highlight along every roll
    hfCrown = isCov * ( 1.0 - smoothstep( 0.2, 0.65, across ) ) * ( 1.0 - moss ) * ( 1.0 - lich ) * up;
  } else if ( kind < 8.5 ) {
    // ---------------------------------------------------------------- 望砖: vertex colour carries soot; slight dust
    // r5: every brick its own value (+-8 %) and a slight warm / cool hue (firing), a few lighter replaced bricks and a
    // few darker damp ones; a soft 2-4 m world-space drift on top (no texture-scale repetition)
    vec2 hfBc = floor( vMapUv * vec2( 4.0, 8.0 ) );
    float hfBh = fract( sin( dot( hfBc, vec2( 12.9898, 78.233 ) ) ) * 43758.5453 );
    float hfBt = 0.92 + 0.16 * fract( hfBh * 7.13 );
    hfBt *= hfBh > 0.97 ? 1.12 : ( hfBh < 0.03 ? 0.82 : 1.0 );
    float hfHue = ( fract( hfBh * 3.71 ) - 0.5 ) * 0.07;
    diffuseColor.rgb *= ( 0.93 + 0.14 * hfFbm( wp.xz * 0.22 + wp.y * 0.15 ) ) * hfBt * vec3( 1.0 + hfHue, 1.0, 1.0 - hfHue * 1.3 );
    // r5: pixel-scale cloudy smoke deposit (amount aLoc.x from the module's smoke field) and leak stains (aLoc.y):
    // blobs elongated down the slope (world z) with a paler water-washed centre and a brown tide line round each
    vec2 hfQ = vec2( wp.x + wp.y * 0.3, wp.z );
    float hfSk = hfFbm( hfQ * 0.3 ) * 0.6 + hfFbm( hfQ * 0.47 + 0.37 ) * 0.4;
    diffuseColor.rgb *= 1.0 - vHfLoc.x * ( 0.26 * smoothstep( 0.38, 0.72, hfSk ) + 0.06 * texture2D( uHfNoise, hfQ * 1.9 ).a );
    float hfLk = clamp( vHfLoc.y, 0.0, 1.0 );
    float hfLf = texture2D( uHfNoise, vec2( wp.x * 0.45, wp.z * 0.18 ) + 0.31 ).r * 0.72 + texture2D( uHfNoise, vec2( wp.x * 0.21, wp.z * 0.11 ) + 0.57 ).g * 0.28;
    float hfTh = 0.7 - 0.16 * hfLk;
    float hfIn = smoothstep( hfTh, hfTh + 0.03, hfLf );
    float hfRing = smoothstep( hfTh - 0.025, hfTh, hfLf ) * ( 1.0 - smoothstep( hfTh + 0.006, hfTh + 0.03, hfLf ) );
    diffuseColor.rgb *= mix( vec3( 1.0 ), vec3( 0.9, 0.85, 0.77 ), hfIn * hfLk );
    diffuseColor.rgb *= mix( vec3( 1.0 ), vec3( 0.6, 0.52, 0.42 ), hfRing * hfLk );
    hfRough = - 0.04 * hfIn * hfLk;
  } else if ( kind < 9.5 ) {
    // ---------------------------------------------------------------- masonry: vertex moss mask (aLoc.y) + splash grime
    vec4 n1 = texture2D( uHfNoise, vec2( wp.x + wp.z, wp.y ) * 0.9 );
    vec4 n2 = texture2D( uHfNoise, vec2( wp.x - wp.z, wp.y * 1.3 ) * 3.1 );
    float m = smoothstep( 0.32, 0.7, vHfLoc.y * ( 0.5 + 0.9 * n1.g ) + 0.25 * ( n2.a - 0.5 ) );
    vec3 mossC = mix( vec3( 0.055, 0.075, 0.03 ), vec3( 0.14, 0.16, 0.06 ), n2.b );
    diffuseColor.rgb = mix( diffuseColor.rgb, mossC, m * 0.92 );
    hfRough = m * 0.3;
  } else if ( kind > 10.5 ) {
    // ---------------------------------------------------------------- r3b: fallen leaf (colour = instance colour; no map)
    float along = vHfLoc.y, acr = abs( vHfLoc.x - 0.5 ) * 2.0;
    vec4 nL = texture2D( uHfNoise, vHfLoc * vec2( 1.3, 0.9 ) + fract( vHfTile.w * 0.137 ) );
    float rib = 1.0 - smoothstep( 0.0, 0.07, acr );
    float vein = ( 1.0 - smoothstep( 0.0, 0.12, abs( fract( along * 6.0 + acr * 2.2 ) - 0.5 ) ) ) * smoothstep( 0.15, 0.6, acr ) * 0.5;
    float decay = smoothstep( 0.55, 0.95, acr + 0.35 * ( nL.g - 0.5 ) );      // darker, rotted margins
    vec3 c = vColor.rgb * ( 0.82 + 0.36 * nL.r );
    c *= 1.0 - 0.18 * rib - 0.12 * vein;
    c = mix( c, c * vec3( 0.55, 0.45, 0.4 ), decay * 0.7 );
    diffuseColor.rgb = c;
    hfRough = 0.1 * decay;
  } else {
    // ---------------------------------------------------------------- iron: rust blooms
    vec4 n1 = texture2D( uHfNoise, wp.xz * 3.7 + wp.y * 2.1 );
    float rust = smoothstep( 0.45, 0.75, n1.g * 0.7 + n1.a * 0.4 );
    diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.22, 0.10, 0.045 ), rust * 0.65 );
    hfRough = rust * 0.2;
  }
}
`;
const FRAG_ROUGH = /* glsl */`
roughnessFactor = clamp( roughnessFactor + hfRough, 0.0, 1.0 );
roughnessFactor = mix( roughnessFactor, min( roughnessFactor, 0.17 ), hfCrown * clamp( uHfWet, 0.0, 1.0 ) );
`;
// point lights below a roof piece's bed plane are inside the hall: the roof occludes them (no orange speckle on tiles)
const POINT_GATE = /* glsl */`
		getPointLightInfo( pointLight, geometryPosition, directLight );
		if ( vHfTile.x < 5.5 ) directLight.color *= smoothstep( - 0.02, 0.08, dot( directLight.direction, vHfUp ) );
`;

function insertAfter(src, anchor, code) { const i = src.indexOf(anchor); return i < 0 ? src : src.slice(0, i + anchor.length) + '\n' + code + src.slice(i + anchor.length); }

export function hfObc(noiseTex, wetU) {
  return function onBeforeCompile(shader) {
    shader.uniforms.uHfNoise = { value: noiseTex };
    shader.uniforms.uHfWet = wetU || { value: 0 };
    let vs = shader.vertexShader;
    vs = insertAfter(vs, '#include <common>', VERT_PARS);
    vs = insertAfter(vs, '#include <uv_vertex>', VERT_UV);
    vs = insertAfter(vs, '#include <project_vertex>', VERT_MAIN);
    shader.vertexShader = vs;
    let fs = shader.fragmentShader;
    fs = insertAfter(fs, '#include <common>', FRAG_PARS);
    fs = insertAfter(fs, '#include <color_fragment>', FRAG_COLOR);
    fs = insertAfter(fs, '#include <roughnessmap_fragment>', FRAG_ROUGH);
    const lf = THREE.ShaderChunk.lights_fragment_begin.replace('getPointLightInfo( pointLight, geometryPosition, directLight );', POINT_GATE);
    fs = fs.replace('#include <lights_fragment_begin>', lf);
    shader.fragmentShader = fs;
  };
}
const KEY = 'hall_frame_hf_v7';

// ==================================================================================================================
// r5 (detail#6 / arch#19): Suzhou 栗壳色 chestnut lacquer on the library wood_frame clones. Runs right after
// <map_fragment> (texture x material colour, BEFORE vertex colours): the grain / flame figure is compressed toward a
// coarse-mip local mean (lacquer fills the grain; it reads only in highlights), the orange fir tone is pulled to a
// deeper red-brown chestnut, and two ALU-only ageing features are added (no extra sampler): 蛇腹断 lacquer crazing
// (fine transverse cracks ~2-3 cm apart, footprint-faded) and 1-3 mm seasoning checks along the grain. UV convention of
// hall_frame geometry: U along the member (metres), V around / across. Identical code for every clone -> ONE program.
const WOOD_PARS = /* glsl */`
float hwH( float n ) { return fract( sin( n * 127.1 + 0.31 ) * 43758.5453 ); }
float hwH2( vec2 p ) { return fract( sin( dot( p, vec2( 127.1, 311.7 ) ) ) * 43758.5453 ); }
float hwN( float x ) { float i = floor( x ), f = fract( x ); f = f * f * ( 3.0 - 2.0 * f ); return mix( hwH( i ), hwH( i + 1.0 ), f ); }
`;
const WOOD_MAP = /* glsl */`
#ifdef USE_MAP
{
  vec3 hwM = max( diffuse * texture2D( map, vMapUv, 8.0 ).rgb, vec3( 1e-4 ) );
  vec3 hwC = hwM * pow( max( diffuseColor.rgb, vec3( 1e-5 ) ) / hwM, vec3( HW_GRAIN ) );
  float hwL = dot( hwC, vec3( 0.2126, 0.7152, 0.0722 ) );
  hwC = mix( vec3( hwL ), hwC, HW_SAT ) * HW_TINT;
  vec2 hq = vMapUv * 2.0;
  // 蛇腹断: transverse lacquer cracks, wavy rows, each running part-way round the member
  float hwB = hq.x * 38.0 + 0.6 * hwN( hq.y * 9.0 );
  float hwId = floor( hwB ), hwF = fract( hwB ), hwFw = fwidth( hwB );
  float hwSeg = step( 0.58, hwN( hq.y * 11.0 + hwId * 3.7 ) ) * step( 0.25, hwH( hwId * 1.37 ) );
  float hwCrz = ( 1.0 - smoothstep( 0.018, 0.018 + 1.2 * hwFw + 0.015, abs( hwF - 0.25 - 0.5 * hwH( hwId ) ) ) ) * hwSeg;
  hwCrz *= ( 1.0 - smoothstep( 0.08, 0.25, hwFw ) ) * smoothstep( 0.45, 0.72, hwN( hq.x * 1.3 + 3.0 * hwN( hq.y * 2.0 + 7.1 ) ) );   // in patches
  // seasoning checks: 1-3 mm open splits along the grain, 0.5-1.4 m long, tapered
  float hwV = hq.y * 5.0 + 0.35 * hwN( hq.x * 2.3 );
  float hwI2 = floor( hwV ), hwSx = hq.x * 0.7 + hwH( hwI2 ) * 5.0;
  float hwTp = sin( 3.14159 * fract( hwSx ) );
  float hwW2 = ( 0.0025 + 0.005 * hwH( hwI2 + 3.1 ) ) * hwTp;
  float hwFw2 = fwidth( hwV );
  float hwChk = step( 0.72, hwH2( vec2( hwI2, floor( hwSx ) ) ) ) * ( 1.0 - smoothstep( hwW2, hwW2 + hwFw2, abs( fract( hwV ) - 0.5 ) ) );
  hwChk *= smoothstep( 0.1, 0.35, hwTp ) * ( 1.0 - smoothstep( 0.08, 0.25, hwFw2 ) );
  hwC *= ( 1.0 - HW_CRAZE * hwCrz ) * ( 1.0 - 0.7 * hwChk );
  diffuseColor.rgb = hwC;
}
#endif
`;
// after <color_fragment>: vertex colours that carry a BLUE EXCESS (b - r > 0.06) mark weathered / UV-silvered timber
// (porch column feet, eave rafter tips, 飞椽): a multiplier cannot grey a saturated chestnut albedo, so mix toward a
// light silver-grey of the same luminance instead
const WOOD_GREY = /* glsl */`
#if defined( USE_COLOR ) || defined( USE_COLOR_ALPHA )
{
  float hwG = clamp( ( vColor.b - vColor.r - 0.045 ) * 3.0, 0.0, 0.85 );
  float hwLg = dot( diffuseColor.rgb, vec3( 0.2126, 0.7152, 0.0722 ) );
  diffuseColor.rgb = mix( diffuseColor.rgb, vec3( hwLg ) * vec3( 1.04, 1.0, 0.93 ) * 1.5, hwG );
}
#endif
`;
/**
 * Chain the chestnut-lacquer patch onto a (library-upgraded) MeshStandardMaterial. Call AFTER mats.upgrade(); the
 * library keeps a module hook chained after its live hook on later upgrade() calls. opts: grain (0..1 exponent: lower =
 * flatter figure), sat, tint [r,g,b], craze. Same opts -> same program.
 */
export function chestnutLacquer(m, opts = {}) {
  const o = { grain: 0.45, sat: 0.9, tint: [0.69, 0.625, 0.57], craze: 0.1, ...opts };
  const f = (v) => Number(v).toFixed(4);
  const defs = `#define HW_GRAIN ${f(o.grain)}\n#define HW_SAT ${f(o.sat)}\n#define HW_TINT vec3( ${o.tint.map(f).join(', ')} )\n#define HW_CRAZE ${f(o.craze)}\n`;
  const prevObc = m.onBeforeCompile, prevKey = m.customProgramCacheKey;
  const key = 'hfwood2|' + [o.grain, o.sat, o.craze, ...o.tint].map(f).join(',');
  m.onBeforeCompile = function (shader, r) {
    if (prevObc) prevObc.call(this, shader, r);
    let fs = shader.fragmentShader;
    if (fs.indexOf('#include <map_fragment>') < 0) { console.warn('[hall_frame] chestnutLacquer: no map_fragment in', m.name); return; }
    fs = insertAfter(fs, '#include <common>', defs + WOOD_PARS);
    fs = insertAfter(fs, '#include <map_fragment>', WOOD_MAP);
    fs = insertAfter(fs, '#include <color_fragment>', WOOD_GREY);
    shader.fragmentShader = fs;
  };
  m.customProgramCacheKey = function () { return (prevKey ? prevKey.call(this) : '') + '|' + key; };
  m.needsUpdate = true;
  return m;
}

/**
 * Create one member of the family. tex: {map, normalMap, roughnessMap}; props: extra MeshStandardMaterial props.
 * r3b: every member is upgraded with the SAME library feature set (sky visibility, micro-detail, parallax occlusion from
 * roughnessMap.a) so the family stays ONE program; per-member detail preset / POM depth are uniforms. r3: { detail, pom }.
 */
export function hfMaterial(ctx, name, tex, props = {}, wetOpts = {}, r3 = {}) {
  const m = new THREE.MeshStandardMaterial({
    name, map: tex.map, normalMap: tex.normalMap, roughnessMap: tex.roughnessMap,
    roughness: 1, metalness: 0, vertexColors: true, ...props,
  });
  m.onBeforeCompile = hfObc(ctx.noiseTexture, ctx.env?.uniforms?.uWetness);
  m.customProgramCacheKey = () => KEY;
  try { ctx.mats.applyWetness(m, { exposure: 'auto', puddles: false, ...wetOpts }); } catch (e) { console.warn('[hall_frame] applyWetness', e); }
  if (ctx.mats.upgrade) {
    try {
      ctx.mats.upgrade(m, { detail: r3.detail || 'brick', pom: { depth: 0.002, layers: 16, fade: 6, shadow: 0.6, ...(r3.pom || {}) } });
    } catch (e) { console.warn('[hall_frame] upgrade', e); }
  }
  return m;
}

/** Add the attributes the family expects (aLoc per vertex if missing). */
export function ensureLoc(g, def = [0.5, 0]) {
  if (g.attributes.aLoc) return g;
  const n = g.attributes.position.count, a = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) { a[i * 2] = def[0]; a[i * 2 + 1] = def[1]; }
  g.setAttribute('aLoc', new THREE.BufferAttribute(a, 2));
  return g;
}

/**
 * InstancedMesh in the family. items: [{ m: Matrix4, c: [r,g,b] | number, t: [kind, moss, soot, seed] }]
 */
export function hfInstanced(THREE_, geo, mat, items, name) {
  ensureLoc(geo);
  const n = Math.max(1, items.length);
  const im = new THREE.InstancedMesh(geo, mat, n);
  im.name = name;
  const at = new Float32Array(n * 4);
  const col = new THREE.Color();
  const I = new THREE.Matrix4();
  for (let i = 0; i < n; i++) {
    const it = items[i] || { m: I, c: 1, t: [9, 0, 0, 0] };
    im.setMatrixAt(i, it.m || I);
    if (typeof it.c === 'number') col.setRGB(it.c, it.c, it.c); else if (it.c) col.setRGB(it.c[0], it.c[1], it.c[2]); else col.setRGB(1, 1, 1);
    im.setColorAt(i, col);
    const t = it.t || [9, 0, 0, 0];
    at[i * 4] = t[0]; at[i * 4 + 1] = t[1]; at[i * 4 + 2] = t[2]; at[i * 4 + 3] = t[3];
  }
  geo.setAttribute('aTile', new THREE.InstancedBufferAttribute(at, 4));
  im.instanceMatrix.needsUpdate = true;
  if (im.instanceColor) im.instanceColor.needsUpdate = true;
  im.computeBoundingSphere();
  im.computeBoundingBox?.();
  return im;
}
